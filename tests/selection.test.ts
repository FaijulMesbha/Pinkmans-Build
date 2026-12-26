/**
 * Segment 10 · task 10.3 — selection arithmetic (design §8.4 multi-select).
 *
 * Pure pins: plain click replaces, ⌘/Ctrl-click toggles, shift-click selects
 * the inclusive range from the anchor in the ON-SCREEN order (the order the
 * user sees, not the store's), and a missing anchor degrades to a plain
 * click instead of selecting nothing.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applySelectionClick,
	clearSelection,
	EMPTY_SELECTION,
	isSelected,
	rangeSelection,
	rowIds,
	selectedCount,
	selectedRows,
	selectSingle,
	toggleSelection,
	type SelectionState,
} from "../components/waffle/selection.ts";

const ROWS = ["a", "b", "c", "d", "e"];

const rowsOf = (...ids: string[]) =>
	ids.map((id) => ({ task: { id } }));

describe("a plain click", () => {
	it("selects exactly one row and sets the anchor", () => {
		assert.deepEqual(applySelectionClick(EMPTY_SELECTION, "c", ROWS), {
			ids: ["c"],
			anchorId: "c",
		});
		assert.deepEqual(selectSingle("a"), { ids: ["a"], anchorId: "a" });
	});

	it("replaces an earlier multi-selection", () => {
		const multi = applySelectionClick(EMPTY_SELECTION, "b", ROWS, { metaKey: true });
		const more = applySelectionClick(multi, "d", ROWS, { ctrlKey: true });
		assert.deepEqual(applySelectionClick(more, "a", ROWS), { ids: ["a"], anchorId: "a" });
	});
});

describe("⌘/Ctrl-click", () => {
	it("toggles a row in and out, keeping the others", () => {
		const one = toggleSelection(EMPTY_SELECTION, "b");
		const two = toggleSelection(one, "d");
		assert.deepEqual(two, { ids: ["b", "d"], anchorId: "d" });
		assert.deepEqual(toggleSelection(two, "b"), { ids: ["d"], anchorId: "d" });
		assert.deepEqual(applySelectionClick(two, "e", ROWS, { metaKey: true }).ids, ["b", "d", "e"]);
	});

	it("ctrl works like meta (Windows/Linux)", () => {
		assert.deepEqual(applySelectionClick(EMPTY_SELECTION, "c", ROWS, { ctrlKey: true }).ids, ["c"]);
	});
});

describe("shift-click ranges", () => {
	it("extends forward from the anchor, inclusive, in screen order", () => {
		const anchored = selectSingle("b");
		assert.deepEqual(rangeSelection(anchored, "d", ROWS), {
			ids: ["b", "c", "d"],
			anchorId: "b",
		});
	});

	it("extends backward too, still in screen order", () => {
		const anchored = selectSingle("d");
		assert.deepEqual(rangeSelection(anchored, "b", ROWS).ids, ["b", "c", "d"]);
	});

	it("keeps the anchor after the range, so a second shift-click re-ranges", () => {
		const once = applySelectionClick(selectSingle("b"), "d", ROWS, { shiftKey: true });
		assert.deepEqual(applySelectionClick(once, "e", ROWS, { shiftKey: true }).ids, ["b", "c", "d", "e"]);
		assert.equal(once.anchorId, "b");
	});

	it("degrades to a plain click when there is no usable anchor", () => {
		assert.deepEqual(rangeSelection(EMPTY_SELECTION, "c", ROWS), selectSingle("c"));
		assert.deepEqual(
			rangeSelection({ ids: ["z"], anchorId: "z" }, "c", ROWS),
			selectSingle("c"),
			"an anchor that is no longer on screen cannot range",
		);
	});
});

describe("the bulk bar's inputs", () => {
	it("counts and tests membership", () => {
		const state: SelectionState = { ids: ["b", "d"], anchorId: "d" };
		assert.equal(selectedCount(state), 2);
		assert.equal(isSelected(state, "b"), true);
		assert.equal(isSelected(state, "a"), false);
	});

	it("returns the selected rows in list order, not click order", () => {
		const state: SelectionState = { ids: ["e", "b"], anchorId: "e" };
		assert.deepEqual(
			selectedRows(state, rowsOf("a", "b", "c", "d", "e")).map((row) => row.task.id),
			["b", "e"],
		);
	});

	it("rowIds preserves the order on screen", () => {
		assert.deepEqual(rowIds(rowsOf("c", "a", "b")), ["c", "a", "b"]);
	});

	it("clear drops everything", () => {
		assert.deepEqual(clearSelection(), EMPTY_SELECTION);
		assert.equal(selectedCount(clearSelection()), 0);
	});
});

// ---------------------------------------------------------------------------
// The bulk writes the bar makes (segment 10, task 10.3)
// ---------------------------------------------------------------------------

import {
	bulkComplete,
	bulkDelete,
	bulkLabel,
	bulkMove,
	bulkReschedule,
	bulkReschedulePatch,
} from "../components/waffle/task-list.tsx";

const NOW = new Date("2026-11-01T04:00:00.000Z");

interface Call {
	url: string;
	init: RequestInit;
}

function stubFetch(ok = true): { calls: Call[]; fetchImpl: typeof fetch } {
	const calls: Call[] = [];
	const fetchImpl = (async (url: string, init: RequestInit = {}) => {
		calls.push({ url: String(url), init });
		return ok ? Response.json({ ok: true }) : Response.json({ error: "no" }, { status: 500 });
	}) as typeof fetch;
	return { calls, fetchImpl };
}

function headersOf(call: Call): Headers {
	return new Headers(call.init.headers);
}

function bodyOf(call: Call): Record<string, unknown> {
	return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

describe("a bulk reschedule is ONE /tasks/bulk call", () => {
	it("normalises the choice to one patch (the route applies one to all)", () => {
		assert.deepEqual(bulkReschedulePatch("tomorrow", NOW), {
			dueAt: "2026-11-01T16:00:00.000Z",
			dueHasTime: false,
			dueTimezone: null,
		});
		assert.deepEqual(bulkReschedulePatch("evening", NOW), {
			dueAt: "2026-11-01T11:00:00.000Z",
			dueHasTime: true,
			dueTimezone: "Asia/Kuala_Lumpur",
		});
		assert.equal(bulkReschedulePatch({ day: "nope" }, NOW), null);
	});

	it("posts one bulk body with an idempotency key", async () => {
		const { calls, fetchImpl } = stubFetch();
		assert.equal(await bulkReschedule(["a", "b"], "tomorrow", fetchImpl, NOW), true);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.url, "/api/waffle/tasks/bulk");
		assert.deepEqual(bodyOf(calls[0] as Call), {
			ids: ["a", "b"],
			patch: { dueAt: "2026-11-01T16:00:00.000Z", dueHasTime: false, dueTimezone: null },
		});
		assert.ok((headersOf(calls[0] as Call).get("Idempotency-Key") ?? "").length > 0);
	});

	it("a bad choice never reaches the wire", async () => {
		const { calls, fetchImpl } = stubFetch();
		assert.equal(await bulkReschedule(["a"], { day: "nope" }, fetchImpl, NOW), false);
		assert.equal(calls.length, 0);
	});
});

describe("bulk label is one call; complete/delete/move fan out", () => {
	it("label patches all ids in one /tasks/bulk request", async () => {
		const { calls, fetchImpl } = stubFetch();
		assert.equal(await bulkLabel(["a", "b"], ["l-1"], fetchImpl), true);
		assert.equal(calls.length, 1);
		assert.deepEqual(bodyOf(calls[0] as Call), { ids: ["a", "b"], patch: { labelIds: ["l-1"] } });
	});

	it("complete posts one idempotent request per task (the bulk route has no completion)", async () => {
		const { calls, fetchImpl } = stubFetch();
		assert.equal(await bulkComplete(["a", "b"], fetchImpl), 2);
		assert.equal(calls.length, 2);
		for (const call of calls) {
			assert.match(call.url, /^\/api\/waffle\/tasks\/[ab]\/complete$/);
			assert.deepEqual(bodyOf(call), { completed: true });
			assert.ok((headersOf(call).get("Idempotency-Key") ?? "").length > 0);
		}
	});

	it("delete is one soft DELETE per task", async () => {
		const { calls, fetchImpl } = stubFetch();
		assert.equal(await bulkDelete(["a", "b"], fetchImpl), 2);
		assert.equal(calls.length, 2);
		for (const call of calls) {
			assert.equal(call.init.method, "DELETE");
			assert.match(call.url, /^\/api\/waffle\/tasks\/[ab]$/);
		}
	});

	it("move is one move route per task with the target section", async () => {
		const { calls, fetchImpl } = stubFetch();
		assert.equal(await bulkMove(["a"], { projectId: "p-1", sectionId: "s-2" }, fetchImpl), 1);
		assert.equal(calls.length, 1);
		assert.match(calls[0]?.url ?? "", /\/api\/waffle\/tasks\/a\/move$/);
		assert.deepEqual(bodyOf(calls[0] as Call), { projectId: "p-1", sectionId: "s-2" });
	});

	it("a failed store call counts as not applied", async () => {
		const { fetchImpl } = stubFetch(false);
		assert.equal(await bulkComplete(["a"], fetchImpl), 0);
		assert.equal(await bulkDelete(["a"], fetchImpl), 0);
		assert.equal(await bulkMove(["a"], { sectionId: "s-1" }, fetchImpl), 0);
		assert.equal(await bulkLabel(["a"], [], fetchImpl), false);
	});
});
