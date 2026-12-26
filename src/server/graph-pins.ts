/**
 * Node pin ledger — server side of graph pin/unpin (WAFFLE M2,
 * docs/waffle.md #12). A pin HOLDS a node at its current resting
 * position: the renderer's sim keeps fx/fy on it, the merge settle's
 * anchor spring already respects any position, so nothing in the layout
 * engine changes — the pin is bookkeeping + a renderer channel.
 *
 * Storage: data/graph/pins.json ({pins: string[], updatedAt}) —
 * read-modify-write like positions.json, rebuildable, unversioned by the
 * same owner ruling (config.ts PINS_FILE).
 *
 * Sanitizing mirrors commitPositions: only ids of the CURRENT derived
 * view (stored propositions + arg_ implication nodes) survive — a pin on
 * a deleted node silently leaves the ledger. An empty array is a legal
 * write (unpin-everything persists).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PINS_FILE } from "../../config.ts";
import { deriveView, getGraph } from "../core/graph.ts";
import { stores } from "./stores.ts";

/** The pins on disk, filtered to the current view (garbage tolerated). */
export function readGraphPins(): string[] {
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(PINS_FILE, "utf8"));
	} catch {
		return [];
	}
	if (typeof raw !== "object" || raw === null) return [];
	const pins = (raw as { pins?: unknown }).pins;
	if (!Array.isArray(pins)) return [];
	const known = new Set(deriveView(getGraph(stores.graphStore)).nodes.map((n) => n.id));
	const out: string[] = [];
	for (const id of pins) {
		if (typeof id !== "string" || !known.has(id) || out.includes(id)) continue;
		out.push(id);
	}
	return out;
}

/** Validate + persist a PUT body ({pins: [...]}) — returns what survived
 *  (the caller's UI echoes it). Unknown ids drop; duplicates collapse;
 *  order is the body's (stable for the renderer's Set). A body without a
 *  pins ARRAY is garbage, not an unpin-everything command: the ledger is
 *  returned untouched (an empty array, by contrast, IS a real write). */
export function commitGraphPins(input: unknown): string[] {
	const raw = typeof input === "object" && input !== null ? (input as { pins?: unknown }).pins : null;
	if (!Array.isArray(raw)) return readGraphPins();
	const candidate = raw.filter((id): id is string => typeof id === "string");
	const known = new Set(deriveView(getGraph(stores.graphStore)).nodes.map((n) => n.id));
	const pins = [...new Set(candidate)].filter((id) => known.has(id));
	fs.mkdirSync(path.dirname(PINS_FILE), { recursive: true });
	// Tmp + rename — the positions ledger's crash-safety discipline (a
	// torn write must never parse as empty).
	const tmp = `${PINS_FILE}.tmp-${crypto.randomUUID().slice(0, 8)}`;
	try {
		fs.writeFileSync(tmp, JSON.stringify({ pins, updatedAt: new Date().toISOString() }, null, "\t"), "utf-8");
		fs.renameSync(tmp, PINS_FILE);
	} catch (err) {
		try {
			fs.unlinkSync(tmp);
		} catch {
			/* the rename either already happened or the tmp never existed */
		}
		throw err;
	}
	return pins;
}
