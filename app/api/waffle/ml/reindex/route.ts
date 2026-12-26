/**
 * POST /api/waffle/ml/reindex — queue an embedding job for every entry and
 * task (plan 08.4). Returns `{ count }`: how many jobs were enqueued.
 *
 * The jobs themselves are drained by the host's queue runner, one at a time
 * (design §10.2), so this route stays cheap on a 10k-row library. A repeat
 * with the same `Idempotency-Key` returns the first count and enqueues
 * nothing (the global write-route rule).
 */
import { IdempotencyConflictError, applyIdempotent, reindexEmbeddings } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
	const idempotencyKey = req.headers.get("idempotency-key")?.trim() ?? "";
	const deviceId = req.headers.get("x-lh-device-id")?.trim() || null;
	try {
		const run = (): { count: number } => ({ count: reindexEmbeddings() });
		const result =
			idempotencyKey === "" ? run() : applyIdempotent<{ count: number }>(idempotencyKey, deviceId, run);
		return Response.json(result);
	} catch (error) {
		if (error instanceof IdempotencyConflictError) {
			return Response.json({ error: error.message }, { status: error.status });
		}
		console.error("[waffle] POST /api/waffle/ml/reindex failed:", error);
		return Response.json({ error: "internal error" }, { status: 500 });
	}
}
