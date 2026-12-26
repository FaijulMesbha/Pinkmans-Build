/**
 * GET /api/waffle/search?q&mode&limit — the one search box (design §8.7).
 *
 * Thin by law: parse the query string, call `searchAll` once, group the
 * result and return JSON. All SQL, ranking and fusion live in
 * src/server/waffle/search.ts.
 *
 * `mode` is `keyword`, `meaning` or `merged` (the default). A missing
 * embedding model is not an error: `semanticAvailable` says so and merged
 * returns keyword results. The response is grouped — `{ tasks, entries,
 * academic }` — and every row carries a stable `id` (`ownerType:ownerId`).
 */
import { groupSearchResults, searchAll, type SearchMode } from "@/src/server";

export const dynamic = "force-dynamic";

const MODES: readonly SearchMode[] = ["keyword", "meaning", "merged"];
const MAX_LIMIT = 100;

function badRequest(error: string): Response {
	return Response.json({ error }, { status: 400 });
}

export async function GET(req: Request): Promise<Response> {
	const params = new URL(req.url).searchParams;
	const q = params.get("q") ?? "";

	const rawMode = params.get("mode") ?? "merged";
	if (!(MODES as readonly string[]).includes(rawMode)) {
		return badRequest("mode must be keyword, meaning or merged");
	}
	const mode = rawMode as SearchMode;

	let limit: number | undefined;
	const rawLimit = params.get("limit");
	if (rawLimit !== null) {
		limit = Number(rawLimit);
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
			return badRequest(`limit must be an integer between 1 and ${MAX_LIMIT}`);
		}
	}

	try {
		const results = await searchAll(q, mode, limit === undefined ? {} : { limit });
		return Response.json(groupSearchResults(results));
	} catch (error) {
		console.error("[waffle] GET /api/waffle/search failed:", error);
		return Response.json({ error: "internal error" }, { status: 500 });
	}
}
