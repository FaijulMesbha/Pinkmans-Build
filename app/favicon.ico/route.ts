/**
 * /favicon.ico — browsers ask for this path by HTTP regardless of the
 * <link rel="icon"> tag (the metadata export points at the PNG), so a 404
 * landed in every console until this alias served it. The PNG serves fine
 * as an ICO target (every browser sniffs the image type).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PATHS } from "@/config.ts";

export async function GET() {
	// PATHS.root is the app root in dev AND in the standalone bundle.
	const png = await readFile(path.join(PATHS.root, "app", "favicon.png"));
	return new Response(new Uint8Array(png), {
		headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" },
	});
}
