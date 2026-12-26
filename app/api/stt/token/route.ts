/**
 * BYOK mint: the real Deepgram key never leaves the server, but the
 * renderer GETS a short-lived Deepgram credential (grant JWT, or the
 * key's own session token when the key cannot mint) — the renderer opens
 * its WebSocket to Deepgram with it, and audio flows renderer → Deepgram
 * directly, never through this server. `scheme` is the subprotocol the
 * socket must use ("bearer" / "token"). See src/server/waffle/ml/dictation.ts
 * for the mint ladder and why a working listen key can fail grant.
 */
import { mintDictationToken } from "@/src/server";

export async function GET() {
	const minted = await mintDictationToken();
	if (!minted.ok) return Response.json({ message: minted.message }, { status: minted.status });
	return Response.json({ token: minted.token, scheme: minted.scheme });
}
