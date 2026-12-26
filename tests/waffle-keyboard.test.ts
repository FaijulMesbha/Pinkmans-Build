/**
 * Segment 10 · task 10.4 — the keyboard registry and the command palette
 * (design §12.4, §8.4).
 *
 * Pure pins: the new registry entries resolve from a keypress, the G chords
 * map (T/I/M/A), the event spelling matches the surfaces that listen (the
 * ⌘B-bug lesson: one helper, no second spelling), navigation retargeted the
 * graph to `/graph`, and the input guard keeps bare keys inside a field.
 *
 * The acceptance chain — create / edit / complete / reschedule / move /
 * delete with the keyboard — is proved action by action: the four registry
 * keys dispatch to the mounted task surface, and the palette's commands run
 * the other two (the palette itself is unbound by the approved ⌘K decision:
 * WAVE:DEVIATION 25).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	actionForBinding,
	actionForChord,
	bindingForAction,
	chordParts,
	chordPrefixes,
	eventBinding,
	formatBinding,
	isTypingSurface,
	kbdEventForAction,
	KEYBOARD_ACTIONS,
} from "../src/core/keyboard.ts";
import {
	ACTION_ROUTES,
	CHORD_TIMEOUT_MS,
} from "../components/keyboard-shortcuts.tsx";
import {
	COMMAND_PALETTE_EVENT,
	CommandPalette,
	filterCommands,
	nextPaletteIndex,
	paletteCommands,
} from "../components/waffle/command-palette.tsx";
import {
	WAFFLE_KBD_CAPTURE_EVENT,
	WAFFLE_KBD_QUICK_CAPTURE_EVENT,
} from "../components/waffle/capture-dialog.tsx";
import type { Section } from "../src/core/waffle/types.ts";
import type { RescheduleChoice } from "../src/core/waffle/view-model.ts";

/** A minimal KeyboardEvent stand-in: the pure helpers only read these. */
function keyEvent(key: string, modifiers: Partial<KeyboardEvent> = {}): KeyboardEvent {
	return {
		key,
		metaKey: false,
		ctrlKey: false,
		altKey: false,
		shiftKey: false,
		...modifiers,
	} as KeyboardEvent;
}

const section: Section = { id: "s-1", projectId: "p-1", name: "Week 1", sort: null };

describe("the registry entries (design §12.4)", () => {
	it("Q is quick add, ⌘⇧Space is capture, E/Space/⌫ act on the task", () => {
		assert.equal(actionForBinding("q"), "quick-add");
		assert.equal(actionForBinding("mod+shift+space"), "capture");
		assert.equal(actionForBinding("e"), "edit-task");
		assert.equal(actionForBinding("space"), "complete-task");
		assert.equal(actionForBinding("backspace"), "delete-task");
		assert.equal(actionForBinding("?"), "cheat-sheet");
	});

	it("space normalises to the word, so it can carry a modifier", () => {
		assert.equal(eventBinding(keyEvent(" ")), "space");
		assert.equal(eventBinding(keyEvent(" ", { metaKey: true, shiftKey: true })), "mod+shift+space");
		assert.equal(actionForBinding(eventBinding(keyEvent(" ", { metaKey: true, shiftKey: true }))), "capture");
		assert.equal(formatBinding("mod+shift+space").endsWith("Space"), true);
	});

	it("G then T/I/M/A navigates", () => {
		assert.deepEqual(chordPrefixes(), ["g"]);
		assert.deepEqual(chordParts("g t"), ["g", "t"]);
		assert.equal(chordParts("q"), null);
		assert.equal(actionForChord("g", "t"), "nav-today");
		assert.equal(actionForChord("g", "i"), "nav-inbox");
		assert.equal(actionForChord("g", "m"), "nav-memory");
		assert.equal(actionForChord("g", "a"), "nav-academic");
		assert.equal(actionForChord("g", "x"), undefined);
		assert.equal(actionForChord("q", "t"), undefined);
	});

	it("every new action is in the one table (settings + cheat sheet render it)", () => {
		const ids = KEYBOARD_ACTIONS.map((action) => action.id as string);
		for (const id of [
			"quick-add",
			"capture",
			"nav-today",
			"nav-inbox",
			"nav-memory",
			"nav-academic",
			"edit-task",
			"complete-task",
			"delete-task",
		]) {
			assert.ok(ids.includes(id), id);
		}
	});

	it("the event names are the helper's output, shared with the listeners", () => {
		assert.equal(kbdEventForAction("quick-add"), "lh:kbd-quick-add");
		assert.equal(kbdEventForAction("quick-add"), WAFFLE_KBD_QUICK_CAPTURE_EVENT);
		assert.equal(kbdEventForAction("capture"), "lh:kbd-capture");
		assert.equal(kbdEventForAction("capture"), WAFFLE_KBD_CAPTURE_EVENT);
		assert.equal(kbdEventForAction("edit-task"), "lh:kbd-edit-task");
		assert.equal(kbdEventForAction("complete-task"), "lh:kbd-complete-task");
		assert.equal(kbdEventForAction("delete-task"), "lh:kbd-delete-task");
	});
});

describe("navigation retargeted the graph (segment 06's handoff)", () => {
	it("jump-graph goes to /graph, not Today", () => {
		assert.equal(ACTION_ROUTES["jump-graph"], "/graph");
	});

	it("the G destinations are the design's four routes", () => {
		assert.equal(ACTION_ROUTES["nav-today"], "/");
		assert.equal(ACTION_ROUTES["nav-inbox"], "/inbox");
		assert.equal(ACTION_ROUTES["nav-memory"], "/memory");
		assert.equal(ACTION_ROUTES["nav-academic"], "/academic");
	});

	it("the chord wait is short", () => {
		assert.equal(CHORD_TIMEOUT_MS, 1500);
	});
});

describe("the input guard (never fire in a field, except Escape)", () => {
	it("recognises input, textarea, select and contentEditable", () => {
		assert.equal(isTypingSurface({ target: { tagName: "INPUT" } } as unknown as KeyboardEvent), true);
		assert.equal(isTypingSurface({ target: { tagName: "TEXTAREA" } } as unknown as KeyboardEvent), true);
		assert.equal(isTypingSurface({ target: { tagName: "SELECT" } } as unknown as KeyboardEvent), true);
		assert.equal(
			isTypingSurface({ target: { tagName: "DIV", isContentEditable: true } } as unknown as KeyboardEvent),
			true,
		);
		assert.equal(
			isTypingSurface({ target: { tagName: "DIV", isContentEditable: false } } as unknown as KeyboardEvent),
			false,
		);
	});
});

describe("the command palette's commands", () => {
	interface Ran {
		what: string;
		arg?: string;
	}

	const context = (ran: Ran[]) => ({
		task: { id: "t-1", title: "Call the dentist" },
		sections: [section],
		onCapture: () => ran.push({ what: "capture" }),
		onNavigate: (href: string) => ran.push({ what: "navigate", arg: href }),
		onComplete: (id: string) => ran.push({ what: "complete", arg: id }),
		onReschedule: (id: string, choice: RescheduleChoice) =>
			ran.push({
				what: "reschedule",
				arg: `${id}:${typeof choice === "string" ? choice : choice.day}`,
			}),
		onMove: (id: string, sectionId: string) => ran.push({ what: "move", arg: `${id}:${sectionId}` }),
	});

	it("lists capture / navigate / complete / reschedule (plus move) for a task", () => {
		const commands = paletteCommands(context([]));
		const groups = new Set(commands.map((command) => command.group));
		assert.deepEqual([...groups].sort(), ["capture", "complete", "move", "navigate", "reschedule"]);
		assert.ok(commands.some((command) => command.label === "Today"));
		assert.ok(commands.some((command) => command.label.includes("Call the dentist")));
	});

	it("runs each command with the active task", () => {
		const ran: Ran[] = [];
		const commands = paletteCommands(context(ran));
		const byId = (id: string) => {
			const command = commands.find((candidate) => candidate.id === id);
			assert.ok(command, id);
			return command;
		};
		byId("capture").run();
		byId("navigate-/inbox").run();
		byId("complete-task").run();
		byId("reschedule-tomorrow").run();
		byId("reschedule-evening").run();
		byId("move-s-1").run();
		assert.deepEqual(ran, [
			{ what: "capture" },
			{ what: "navigate", arg: "/inbox" },
			{ what: "complete", arg: "t-1" },
			{ what: "reschedule", arg: "t-1:tomorrow" },
			{ what: "reschedule", arg: "t-1:evening" },
			{ what: "move", arg: "t-1:s-1" },
		]);
	});

	it("without a task there is nothing to complete, reschedule or move", () => {
		const commands = paletteCommands({ sections: [section] });
		assert.deepEqual(
			commands.map((command) => command.group),
			["capture", "navigate", "navigate", "navigate", "navigate"],
		);
	});

	it("filters by label or group, and the walk wraps", () => {
		const commands = paletteCommands(context([]));
		assert.deepEqual(
			filterCommands(commands, "inbox").map((command) => command.id),
			["navigate-/inbox"],
		);
		assert.ok(filterCommands(commands, "resched").length === 2, "the group word is searchable");
		assert.deepEqual(filterCommands(commands, "  ").length, commands.length);
		assert.equal(nextPaletteIndex(0, -1, 3), 2);
		assert.equal(nextPaletteIndex(2, 1, 3), 0);
		assert.equal(nextPaletteIndex(0, 1, 0), 0);
	});

	it("renders its groups and commands when open, nothing when closed", () => {
		const html = renderToStaticMarkup(
			React.createElement(CommandPalette, {
				open: true,
				commands: paletteCommands(context([])),
				onClose: () => {},
			}),
		);
		assert.ok(html.includes('data-testid="command-palette"'));
		for (const group of ["Capture", "Navigate", "Complete", "Reschedule", "Move"]) {
			assert.ok(html.includes(`>${group}<`), group);
		}
		assert.ok(html.includes('data-testid="command-complete-task"'));
		assert.ok(html.includes('data-testid="command-reschedule-tomorrow"'));
		assert.ok(html.includes('data-testid="command-move-s-1"'));
		assert.equal(
			renderToStaticMarkup(
				React.createElement(CommandPalette, { open: false, commands: [], onClose: () => {} }),
			),
			"",
		);
	});
});

describe("the ⌘K decision is explicit (WAVE:DEVIATION 25)", () => {
	it("the model picker keeps mod+k", () => {
		assert.equal(actionForBinding("mod+k"), "open-model-picker");
	});

	it("the palette is unbound and opens on its own event", () => {
		assert.equal(COMMAND_PALETTE_EVENT, "lh:kbd-command-palette");
		assert.equal(kbdEventForAction("command-palette"), COMMAND_PALETTE_EVENT);
		assert.equal(bindingForAction("command-palette"), "");
		assert.ok(!KEYBOARD_ACTIONS.some((action) => action.id === "command-palette"));
	});
});

describe("the keyboard-only acceptance chain", () => {
	it("create → Q, edit → E, complete → Space, delete → ⌫", () => {
		const chain = [
			["q", "quick-add", "lh:kbd-quick-add"],
			["e", "edit-task", "lh:kbd-edit-task"],
			["space", "complete-task", "lh:kbd-complete-task"],
			["backspace", "delete-task", "lh:kbd-delete-task"],
		] as const;
		for (const [binding, action, event] of chain) {
			assert.equal(actionForBinding(binding), action);
			assert.equal(kbdEventForAction(action), event);
		}
	});

	it("reschedule and move run from the palette's commands", () => {
		const ran: string[] = [];
		const commands = paletteCommands({
			task: { id: "t-1", title: "Call the dentist" },
			sections: [section],
			onReschedule: (id, choice) =>
				ran.push(`${id}:${typeof choice === "string" ? choice : choice.day}`),
			onMove: (id, sectionId) => ran.push(`${id}->${sectionId}`),
		});
		commands.find((command) => command.id === "reschedule-tomorrow")?.run();
		commands.find((command) => command.id === "move-s-1")?.run();
		assert.deepEqual(ran, ["t-1:tomorrow", "t-1->s-1"]);
	});
});
