/**
 * GET  /api/graph/pins — the pinned node ids (current view only).
 * PUT  /api/graph/pins — persist a new pin set ({pins: string[]}); the
 *      response echoes what survived sanitizing. See
 *      src/server/graph-pins.ts (WAFFLE M2, docs/waffle.md #12).
 *
 *   PUT → 200 {pins: [...]}
 */
import { commitGraphPins, readGraphPins } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ pins: readGraphPins() });
}

export async function PUT(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "invalid JSON body" }, { status: 400 });
	}
	return Response.json({ pins: commitGraphPins(body) });
}
