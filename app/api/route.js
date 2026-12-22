export const maxDuration = 60;
export const dynamic = 'force-dynamic';

import { NextResponse } from "next/server";
import OpenAI from "openai";
import { v4 as uuidv4 } from 'uuid';
import db from '@/app/db'
import { UUID, ObjectId } from '@datastax/astra-db-ts';
import {v2 as cloudinary} from 'cloudinary';
import { getToken } from 'next-auth/jwt';

const openai = new OpenAI(process.env.OPENAI_API_KEY);

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

export async function POST(req) {

	let { capture } = await req.json();

	let image = await cloudinary.uploader.upload(capture.image);
	let imageDescription = await analysisImage(capture.image);

	if (imageDescription === "Nie rozpoznano obiektu.") {
		return NextResponse.json({
			success: true,
			entry: {
				object: "Nierozpoznany obiekt",
				species: "Nieznany",
				approximateWeight: "Nieznana",
				approximateHeight: "Nieznany",
				weight: 0,
				height: 0,
				hp: 0,
				attack: 0,
				defense: 0,
				speed: 0,
				type: "Nieznany",
				description: "Nie rozpoznano obiektu.",
				voiceJobToken: "/no-object.wav",
			}
		}, { status: 200 });
	}

	let entry = await generateEntry(imageDescription);
	let vector = await getEmbedding(imageDescription);

	console.log("AI ENTRY:", {
		object: entry.object,
		isPokemon: entry.isPokemon,
		englishName: entry.englishName,
	});

	let no;
	if (entry.isPokemon && entry.englishName) {
		const pokeData = await fetchPokeApi(entry.englishName);
		console.log("POKEAPI RESULT:", pokeData);
		if (pokeData) {
			no = pokeData.id; // prawdziwy numer z Pokédexa (1–1999)
			entry.hp = pokeData.hp;
			entry.attack = pokeData.attack;
			entry.defense = pokeData.defense;
			entry.speed = pokeData.speed;
			entry.weight = pokeData.weightKg;
			entry.height = pokeData.heightCm;
			entry.approximateWeight = `${pokeData.weightKg} kg`;
			entry.approximateHeight = `${pokeData.heightCm} cm`;
			entry.officialImage = pokeData.officialImage; // oficjalny artwork z PokéAPI
		} else {
			// Awaryjnie, gdyby PokéAPI zwróciło 404 (np. literówka w nazwie)
			no = await getNoObject();
		}
	} else {
		// Zwykły przedmiot / zwierzę / człowiek -> numerki od 2000 wzwyż
		no = await getNoObject();
	}

	entry.$vector = vector;
	entry.image = image.secure_url;
	entry.no = no;

	let poke = await addToDatabase(req, entry);

	return NextResponse.json({
		success: true,
		entry,
	}, {
		status: 200
	});
};

const fetchPokeApi = async (englishName) => {
	try {
		const slug = englishName
			.toLowerCase()
			.trim()
			.replace(/[^a-z0-9-]/g, '-')
			.replace(/-+/g, '-');

		// 1. Próbujemy bezpośrednio (działa dla większości Pokémonów, np. pikachu, charizard, pecharunt)
		let res = await fetch(`https://pokeapi.co/api/v2/pokemon/${slug}`);

		// 2. Jeśli 404 (np. mimikyu, aegislash, morpeko, lycanroc), szukamy przez pokemon-species
		if (!res.ok) {
			const speciesRes = await fetch(`https://pokeapi.co/api/v2/pokemon-species/${slug}`);
			if (!speciesRes.ok) return null;

			const speciesData = await speciesRes.json();
			const defaultVariety =
				speciesData.varieties?.find((v) => v.is_default)?.pokemon?.name ||
				speciesData.varieties?.[0]?.pokemon?.name;

			if (!defaultVariety) return null;

			res = await fetch(`https://pokeapi.co/api/v2/pokemon/${defaultVariety}`);
			if (!res.ok) return null;
		}

		const data = await res.json();

		const getStat = (name) => data.stats.find((s) => s.stat.name === name)?.base_stat ?? 50;
		const officialArt =
			data.sprites?.other?.['official-artwork']?.front_default ||
			data.sprites?.front_default ||
			null;

		return {
			id: data.id,
			hp: getStat('hp'),
			attack: getStat('attack'),
			defense: getStat('defense'),
			speed: getStat('speed'),
			weightKg: data.weight / 10, // hektogramy -> kg
			heightCm: data.height * 10, // decymetry -> cm
			officialImage: officialArt,
		};
	} catch (err) {
		console.error("Błąd PokéAPI:", err);
		return null;
	}
};

const generateEntry = async (imageDescription) => {
	const completion = await openai.chat.completions.create({
		messages: [
		  {
			role: "system",
			content: "Jesteś Pokedexem generującym JSON. Wszystkie wartości tekstowe (object, species, approximateWeight, approximateHeight, type) podawaj wyłącznie po polsku, ale nazwy kluczy JSON zostaw dokładnie takie: isPokemon, englishName, object, species, approximateWeight, approximateHeight, weight, height, hp, attack, defense, speed, type. Pole isPokemon ustaw na true tylko jeśli obiekt to oficjalny Pokemon (w tym generacje 1-9 i DLC), w przeciwnym razie false. Pole englishName to dokładna angielska nazwa Pokemona małą literą w formacie URL (np. 'pikachu', 'pecharunt', 'mr-mime', 'charizard'), a dla zwykłych obiektów pusty string ''. Przykład dla Pikachu: {isPokemon: true, englishName: 'pikachu', object: 'Pikachu', species: 'Mysz', approximateWeight: '6 kg', approximateHeight: '40 cm', weight: 6, height: 40, hp: 35, attack: 55, defense: 40, speed: 90, type: 'Elektryczny'}. Przykład dla przedmiotu: {isPokemon: false, englishName: '', object: 'Kubek', species: 'Naczynie', ..., type: 'Nieożywiony'}. Dla człowieka: isPokemon false, englishName '', species 'Człowiek', object 'Człowiek', type 'Normalny'."
		  },
		  { role: "user", content: imageDescription },
		],
		model: "gpt-4o",
		response_format: { type: "json_object" },
	});
	let entry = JSON.parse(completion.choices[0].message.content);
	entry.description = imageDescription;
	entry._id = UUID.v4();
	return entry;
}

const getNoObject = async () => {
	const collection = db.collection('pokedex');
	// Szukamy największego numeru wyłącznie z puli dla zwykłych obiektów (>= 2000)
	let poke = await collection.findOne(
		{ no: { $gte: 2000 } },
		{ sort: { no: -1 } }
	);
	return poke && poke.no >= 2000 ? poke.no + 1 : 2000;
}

const addToDatabase = async (req, entry) => {

	const token = await getToken({ req });
	const users = db.collection('users');

	let user = {}

	console.log(`1. addToDatabase`)

	if (token) {
		user = await users.findOne({
			providerAccountId: token.sub,
		});
	}

	let userObject = user ? {
		user_id: user._id,
		userName: user.name,
		userAvatar: user.avatar,
	} : {};

	console.log(`2. addToDatabase.user`, userObject)
	
	const collection = db.collection('pokedex');

	const ifAlreadyExists = await collection.findOne({ 
		object: entry.object,
		user_id: user._id
	});

	if(ifAlreadyExists){
		console.log(`3. addToDatabase.ifAlreadyExists`, {
			...ifAlreadyExists,
		});
		return ifAlreadyExists
	}

	console.log(`3. addToDatabase.skipped.ifAlreadyExists`, {
		...entry,
		...userObject,
	});

	let poke = await collection.insertOne({
		...entry,
		...userObject,
	});

	if(user){
		user.pokedexEntries = user.pokedexEntries ? user.pokedexEntries + 1 : 1;
		await users.updateOne({
			_id: user._id,
		}, {
			$set: {
				pokedexEntries: user.pokedexEntries
			}
		});
	}
	return poke
}

const generateVoice = async (description) => {
	let headers = getHeaders();
	const voice = await fetch('https://api.fakeyou.com/tts/inference', {
		method: 'POST',
		headers,
		body: JSON.stringify({
			tts_model_token: 'weight_dh8zry5bgkfm0z6nv3anqa9y5',
			uuid_idempotency_token: uuidv4(),
			inference_text: description,
		})
	})
	.then(res => res.json())
	.catch(err =>{
		console.log(err)
	});
	return voice.inference_job_token
}

const getEmbedding = async (text) => {
	const vector = await openai.embeddings.create({
		model: "text-embedding-3-small",
		input: text,
		dimensions: 1024,
	});
	return vector.data[0].embedding
}

const analysisImage = async (image) => {
	const completion = await openai.chat.completions.create({
		model: "gpt-4o",
		messages: [{ 
			role: "system", 
			content: "Jesteś Pokedexem. Mówisz wyłącznie po polsku. Rozpoznajesz główny obiekt, zwierzę, człowieka, przedmiot codziennego użytku lub Pokemona na zdjęciu (w tym zabawki, rysunki, karty lub ekrany oraz Pokemony wszystkich generacji 1-9 wraz z DLC The Hidden Treasure of Area Zero, np. Pecharunt). Jeśli na zdjęciu jest Pokemon, zanim podasz jego nazwę, dokładnie przeanalizuj jego kształt, kolory, oczy i charakterystyczne detale, aby nie pomylić go z podobnie wyglądającym Pokemonem. Jeśli na zdjęciu jest zwykłe zwierzę lub przedmiot, normalnie go opisz po polsku w stylu Pokedexa. Przykład dla Pikachu: 'Pikachu. To Pokemon typu elektrycznego...'. Przykład dla kota: 'Kot domowy. To zwinny ssak z rodziny kotowatych...'. Przykład dla kubka: 'Kubek. To naczynie codziennego użytku...'. Odpowiedz dokładnie 'Nie rozpoznano obiektu.' wyłącznie wtedy, gdy zdjęcie jest zupełnie puste, czarne lub kompletnie nieczytelne."
		},
		{
			role: "user",
			content: [
				{ type: "text", text: "Co to jest, Pokedexie?" },
				{
					type: "image_url",
					image_url: {
						url: `${image}`,
						detail: "high"
					}
				}
			]
		}],
	});

	return completion.choices[0].message.content;
}

const getHeaders = () => {
	const headers = new Headers();
	const cookie = process.env.FAKEYOU_COOKIE;

	headers.append("content-type", "application/json");
	headers.append("credentials", "include");
	headers.append("cookie", `session=${cookie}`);
	return headers
}
