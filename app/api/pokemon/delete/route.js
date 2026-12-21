import { NextResponse } from "next/server";
import { UUID } from "@datastax/astra-db-ts";
import db from '@/app/db';

export async function POST(req) {
	try {
		const { _id } = await req.json();

		if (!_id) {
			return NextResponse.json(
				{ success: false, error: "Brak _id w żądaniu" },
				{ status: 400 }
			);
		}

		const collection = db.collection('pokedex');

		let result;
		try {
			result = await collection.deleteOne({ _id: new UUID(_id) });
		} catch (e) {}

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
