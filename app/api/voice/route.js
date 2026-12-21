import { NextResponse } from "next/server";
import OpenAI from "openai";
import { v2 as cloudinary } from "cloudinary";
import db from "@/app/db";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export async function POST(req) {
  let { capture } = await req.json();

  try {
    const collection = db.collection("pokedex");

    if (!capture?.description || capture.description === "No object identified.") {
      return NextResponse.json({ success: true, capture }, { status: 200 });
    }

    // Jeśli już ma gotowy dźwięk, nic nie rób
    if (capture.voiceUrl) {
      return NextResponse.json({ success: true, capture }, { status: 200 });
    }

    // 1. Generujemy głos przez OpenAI TTS (model tts-1, głos onyx/alloy/echo/nova)
    const mp3 = await openai.audio.speech.create({
  model: "gpt-4o-mini-tts",
  voice: "alloy", // możesz też przetestować: "echo" lub "ash"
  input: capture.description,
  instructions:
    "Mów wyłącznie po polsku. Brzmij jak klasyczny, kieszonkowy Pokédex (Dexter) z anime: lekko syntetyczny, chłodny, bardzo rzeczowy i precyzyjny ton encyklopedii. Równe, nieco szybsze tempo, wyraźna dykcja, minimalne emocje, krótka pauza po nazwie Pokemona.",
  speed: 1.08,
});

    const buffer = Buffer.from(await mp3.arrayBuffer());
    const base64Audio = `data:audio/mp3;base64,${buffer.toString("base64")}`;

    // 2. Wrzucamy MP3 do Cloudinary (jako video/raw obsługuje audio)
    const uploadResult = await cloudinary.uploader.upload(base64Audio, {
      resource_type: "video",
      folder: "pokedex_voices",
    });

    capture.voiceUrl = uploadResult.secure_url;
    capture.voiceStatus = "complete_success";

    // 3. Zapisujemy gotowy link w Astra DB
    await collection.updateOne(
      { _id: capture._id },
      {
        $set: {
          voiceUrl: capture.voiceUrl,
          voiceStatus: capture.voiceStatus,
        },
      }
    );

    return NextResponse.json({ success: true, capture }, { status: 200 });
  } catch (err) {
    console.error("Voice error:", err);
    return NextResponse.json(
      { success: false, error: err.message, capture },
      { status: 500 }
    );
  }
}
