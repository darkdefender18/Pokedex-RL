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

		const res = await fetch(`https://pokeapi.co/api/v2/pokemon/${slug}`);
		if (!res.ok) return null;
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
			role: "system"
