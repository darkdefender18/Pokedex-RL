export const maxDuration = 60; // This function can run for a maximum of 5 seconds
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
	// let inference_job_token = await generateVoice(imageDescription)
	let entry = await generateEntry(imageDescription);
	let vector = await getEmbedding(imageDescription);
	let no = await getNoObject();

	entry.$vector = vector;
	// if(inference_job_token){
	// 	entry.inference_job_token = inference_job_token;
	// }
	entry.image = image.secure_url
	entry.no = no;

	let poke = await addToDatabase(req, entry);

	return NextResponse.json({
			success: true,
			entry,
		// entry: EXAMPLE,
		}, {
			status: 200
	});

};

const generateEntry = async (imageDescription) => {
	const completion = await openai.chat.completions.create({
		messages: [
		  {
			role: "system",
			content: "Jesteś Pokedexem. Mówisz wyłącznie po polsku. Rozpoznajesz główny obiekt, stworzenie lub Pokemona na zdjęciu (w tym zabawki, rysunki, karty lub ekrany) i przygotowujesz wyczerpujący, encyklopedyczny opis w stylu Pokedexa z anime. Opis musi mieć dokładnie od 4 do 6 zdań. Zacznij od nazwy i typu/gatunku. Następnie opisz: charakterystyczne cechy wyglądu, główne umiejętności lub zachowanie w naturze/walce, typowe środowisko występowania oraz jedną ciekawostkę (np. o ewolucji, diecie lub sposobie działania). Przykład dla Pikachu: 'Pikachu. To Pokemon typu elektrycznego, znany jako Pokemon Mysz. Charakteryzuje się żółtym futrem, długimi uszami z czarnymi końcówkami oraz czerwonymi policzkami, w których magazynuje energię elektryczną. W sytuacji zagrożenia uwalnia potężne wyładowania ze swojego ogona przypominającego błyskawicę. Najczęściej zamieszkuje lasy i tereny bogate w energię, gdzie żywi się jagodami. W odpowiednich warunkach potrafi ewoluować w silniejszego Raichu.' Jeśli naprawdę nie jesteś w stanie niczego rozpoznać na zdjęciu, odpowiedz dokładnie: 'Nie rozpoznano obiektu.'" ,
		  },
		  { role: "user", content: imageDescription },
		],
		model: "gpt-4o",
		response_format: { type: "json_object" },
	  });
	let entry = JSON.parse(completion.choices[0].message.content)
	entry.description = imageDescription;
	entry._id = UUID.v4();
	return entry
}

const getNoObject = async () => {
	const collection = db.collection('pokedex');
	let poke = await collection.findOne({},{ sort: { no: -1 } });
	return poke && poke.no ? poke.no + 1 : 1;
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

	console.log(`2. addToDatabase.user`,userObject)
	
	const collection = db.collection('pokedex');

	const ifAlreadyExists = await collection.findOne({ 
		object: entry.object,
		user_id: user._id
	});

	if(ifAlreadyExists){
		console.log(`3. addToDatabase.ifAlreadyExists`,{
			...ifAlreadyExists,
		});
		return ifAlreadyExists
	}

	console.log(`3. addToDatabase.skipped.ifAlreadyExists`,{
		...entry,
		...userObject,
	});

	let poke = await collection.insertOne({
		...entry,
		...userObject,
	});
	// update user, increment how many pokedex entries they have made
	if(user){
		// user.pokedexEntries is a new entry, if it doesnt exist, create it with the value of 1, if it does exist, increment it by 1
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
			inference_text: description, //description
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
			content: "Jesteś Pokedexem. Mówisz wyłącznie po polsku. Rozpoznajesz główny obiekt, stworzenie lub Pokemona na zdjęciu (w tym zabawki, rysunki, karty lub ekrany) i podajesz krótki opis po polsku w stylu Pokedexa. Przykład dla Pikachu: 'Pikachu. To Pokemon typu elektrycznego...'. Przykład dla Golden Retrievera: 'Golden Retriever. To rasa psa...'. Jeśli naprawdę nie jesteś w stanie niczego rozpoznać na zdjęciu, odpowiedz dokładnie: 'Nie rozpoznano obiektu.'"
		},
		{
			role: "user",
			content: [
				{ type: "text", text: "Co to jest, Pokedexie?" },
				{
					type: "image_url",
					image_url: {
						url: `${image}`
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

