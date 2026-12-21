import { NextResponse } from "next/server";
import { DataAPIClient, UUID } from "@datastax/astra-db-ts";

const client = new DataAPIClient(process.env.ASTRA_DB_APPLICATION_TOKEN);
const db = client.db('https://8ce1a9d9-fb59-4236-9d4c-451485cff59b-us-east-2.apps.astra.datastax.com');

export async function POST(req) {
	try {
		const { _id } = await req.json();

		if (!_id) {
			return NextResponse.json(
				{ success: false, error: "Brak _id w żądaniu" },
				{ status: 400 }
			);
		}

		console.log("Usuwanie _id:", _id);

		const collection = db.collection('pokedex');

		// 1. Próbujemy usunąć jako natywny UUID z Astra DB
		let result;
		try {
			result = await collection.deleteOne({ _id: new UUID(_id) });
		} catch (e) {
			// Jeśli _id nie jest poprawnym UUID, pomijamy i idziemy do fallbacku
		}

		// 2. Jeśli nic nie usunięto (albo to nie był UUID), próbujemy jako zwykły string
		if (!result || result.deletedCount === 0) {
			result = await collection.deleteOne({ _id });
		}

		return NextResponse.json({
			success: true,
			deletedCount: result?.deletedCount ?? 0,
			pokemon: result,
		}, {
			status: 200
		});
	} catch (err) {
		console.error("Błąd usuwania:", err);
		return NextResponse.json(
			{ success: false, error: err.message },
			{ status: 500 }
		);
	}
}
