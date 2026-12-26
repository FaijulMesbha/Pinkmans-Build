/**
 * Waffle core — turning a typed capture into its kind and actionability
 * (design §8.1, §8.4).
 *
 * `parseCapture` says what the words mean; this module says what the capture
 * *is*. An explicit chip always wins. Otherwise the words are read in one
 * order — preference, then solution — and anything left is a capture. A
 * capture that carries a date, a time, a recurrence or a priority is
 * actionable, and segment 05 turns it into the linked task row. Preference
 * and solution captures are memories, never tasks.
 */

import { parseCapture, type ParseContext, type ParsedCapture } from "./nlp.ts";
import type { EntryKind } from "./types.ts";

/** "why I liked it" words — the memory kinds (design §8.5). */
const PREFERENCE_RE =
	/(?<![\p{L}\p{N}])(?:i\s+like|i\s+love|liked|favourite|favorite)(?![\p{L}\p{N}])/iu;

/** "how I fixed it" words. */
const SOLUTION_RE = /(?<![\p{L}\p{N}])(?:solved|fixed|works\s+now|the\s+fix\s+was)(?![\p{L}\p{N}])/iu;

/** A date, a time, a recurrence or a priority — the things that make a task. */
function hasTemporal(parsed: ParsedCapture): boolean {
	if (parsed.dueAt !== null) return true;
	if (parsed.recurrenceRule !== null) return true;
	return parsed.tokens.some((token) => token.kind === "priority");
}

export function classify(
	text: string,
	chip: EntryKind | null,
	parsed: ParsedCapture,
): { kind: EntryKind; actionable: boolean } {
	// An explicit chip wins over everything the parser inferred.
	if (chip !== null) {
		return { kind: chip, actionable: chip === "capture" && hasTemporal(parsed) };
	}
	if (PREFERENCE_RE.test(text)) return { kind: "preference", actionable: false };
	if (SOLUTION_RE.test(text)) return { kind: "solution", actionable: false };
	if (hasTemporal(parsed)) return { kind: "capture", actionable: true };
	return { kind: "capture", actionable: false };
}

export function buildCapture(input: {
	text: string;
	chip?: EntryKind | null;
	ctx: ParseContext;
}): { parsed: ParsedCapture; kind: EntryKind; actionable: boolean } {
	const parsed = parseCapture(input.text, input.ctx);
	const chip = input.chip ?? null;
	const { kind, actionable } = classify(input.text, chip, parsed);
	// The snapshot carries the final kind, so `entries.meta` and the response
	// agree without the caller patching it.
	return { parsed: { ...parsed, kind }, kind, actionable };
}
