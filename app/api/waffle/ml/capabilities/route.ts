/**
 * GET /api/waffle/ml/capabilities — which cloud media jobs can run at all
 * (cloud wave, 2026-11): `{ ocr, transcript, embedding }`, each a boolean.
 *
 * The capture dialog asks before offering the mic (no Deepgram key = no
 * transcript = nothing the voice note could become). Pure reads of the
 * server's own gates; nothing here calls a provider.
 */
import {
	cloudTranscriptionConfigured,
	embeddingConfigured,
	visionOcrConfigured,
} from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
	try {
		return Response.json({
			ocr: visionOcrConfigured(),
			transcript: cloudTranscriptionConfigured(),
			embedding: embeddingConfigured(),
		});
	} catch (error) {
		console.error("[waffle] GET /api/waffle/ml/capabilities failed:", error);
		return Response.json({ error: "internal error" }, { status: 500 });
	}
}
