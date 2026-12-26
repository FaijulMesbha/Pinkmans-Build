/**
 * The import transport limit — the defect the owner hit on 2026-11-02.
 *
 * Next 16's proxy body clone defaults to 10 MB and silently truncates beyond
 * it. A truncated multipart body fails `request.formData()` ("expected
 * boundary after body"), the route answered an empty 500, and the import UI
 * reported "Invalid import response" for every real slide deck. The owner's
 * Bahasa Melayu PDFs are 7–36 MB, so the transport limit must stay above them.
 *
 * The transport limit is not the only cap: the routes advertise
 * MATERIAL_MAX_BYTES as the largest accepted FILE. If that cap sits too close
 * to the transport limit, a file the route says is acceptable can still be
 * truncated in transit once multipart framing is added — and a truncated body
 * fails parsing before the route's own size check ever runs. The invariant:
 * the material cap must leave at least 4 MB of multipart headroom under
 * `proxyClientMaxBodySize`, while staying above the owner's largest deck
 * (36 MB).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MATERIAL_MAX_BYTES } from "../src/server/waffle/materials.ts";

const MB = 1024 * 1024;

/** Parse a Next body-size setting ("64mb", "1gb", "1048576") into bytes. */
function parseBodyLimit(value: unknown): number {
	assert.equal(typeof value, "string", "proxyClientMaxBodySize must be a string");
	const match = (value as string).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/);
	assert.ok(match, `unparseable proxyClientMaxBodySize: ${JSON.stringify(value)}`);
	const amount = Number(match[1]);
	const unit = match[2] ?? "b";
	const factor = unit === "gb" ? 1024 * MB : unit === "mb" ? MB : unit === "kb" ? 1024 : 1;
	return amount * factor;
}

describe("import uploads", () => {
	it("accepts slide decks larger than Next's 10 MB default", async () => {
		const config = (await import("../next.config.ts")).default;
		assert.equal(config.experimental?.proxyClientMaxBodySize, "64mb");
	});

	it("keeps the material cap under the transport limit with multipart headroom", async () => {
		const config = (await import("../next.config.ts")).default;
		const transportLimit = parseBodyLimit(config.experimental?.proxyClientMaxBodySize);

		// At least 4 MB of headroom for multipart framing, so a file the route
		// advertises as acceptable is never truncated inside the proxy.
		assert.ok(
			MATERIAL_MAX_BYTES <= transportLimit - 4 * MB,
			`material cap ${MATERIAL_MAX_BYTES} must be <= transport limit ${transportLimit} minus 4 MB`,
		);
		// Still covers the owner's largest real deck (36 MB).
		assert.ok(
			MATERIAL_MAX_BYTES >= 36 * MB,
			`material cap ${MATERIAL_MAX_BYTES} must be >= 36 MB`,
		);
	});
});
