/**
 * GUEST SESSION (2026-11-03) — the settings dialog's guest pruning, the
 * effectiveActive clamp, and the guest mode badge, SSR-rendered like
 * render-settings.test.tsx (same tsx classic-JSX shim; fetches don't run
 * under renderToStaticMarkup, so the SSR state IS the loading state and the
 * nav is what carries the assertions).
 *
 * Guest posture: ONLY the device-local sections (appearance = per-browser
 * theme, keyboard = stored on this device) survive; everything else is owner
 * data or host config. A deep link to a hidden section (openSettings("keys"),
 * the first-run flow's initialSection) clamps to the first guest section
 * instead of leaking owner surfaces into the guest's nav or content.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	GUEST_SECTION_IDS,
	SettingsDialogBody,
	effectiveSection,
	sectionsForGuest,
} from "../components/settings/settings-dialog.tsx";
import { GuestModeProvider } from "../components/guest-mode.tsx";
import { ModeBadge } from "../components/mode-badge.tsx";

/** The full opening tag of the element carrying a testid — attribute
 *  order in React output is not contractual, so assertions run on the
 *  whole tag instead of ordered regex chains (render-settings.test.tsx). */
function tagOf(html: string, testid: string): string {
	const i = html.indexOf(`data-testid="${testid}"`);
	assert.ok(i >= 0, `missing ${testid}`);
	return html.slice(html.lastIndexOf("<", i), html.indexOf(">", i) + 1);
}

describe("sectionsForGuest (the pure filter)", () => {
	it("returns exactly appearance + keyboard, in SECTIONS order, same shape", () => {
		const guest = sectionsForGuest();
		assert.deepEqual(
			guest.map((s) => s.id),
			["appearance", "keyboard"],
		);
		// The appearance row precedes the keyboard row in SECTIONS — the
		// filter preserves that order.
		assert.ok(guest.every((s) => GUEST_SECTION_IDS.has(s.id)));
		// Same object shape: labels ride along (the keyboard hint too —
		// the guest's device-local note stays honest).
		assert.equal(guest.find((s) => s.id === "appearance")?.label, "Appearance");
		const keyboard = guest.find((s) => s.id === "keyboard");
		assert.equal(keyboard?.label, "Keyboard");
		assert.equal(keyboard?.hint, "Stored on this device");
	});
});

describe("effectiveSection (the clamp)", () => {
	it("non-guest: passthrough, hidden ids included", () => {
		assert.equal(effectiveSection("keys", false), "keys");
		assert.equal(effectiveSection("remote", false), "remote");
		assert.equal(effectiveSection("keyboard", false), "keyboard");
	});

	it("guest: a visible id passes through, a hidden id clamps to appearance", () => {
		assert.equal(effectiveSection("keyboard", true), "keyboard");
		assert.equal(effectiveSection("appearance", true), "appearance");
		assert.equal(effectiveSection("keys", true), "appearance");
		assert.equal(effectiveSection("general", true), "appearance");
		assert.equal(effectiveSection("remote", true), "appearance");
	});
});

describe("SettingsDialogBody under guest mode (SSR)", () => {
	it("guest nav shows ONLY appearance + keyboard — no Providers/Waffle/Devices", () => {
		const html = renderToStaticMarkup(
			<GuestModeProvider value={true}>
				<SettingsDialogBody onClose={() => {}} />
			</GuestModeProvider>,
		);
		assert.ok(html.includes('data-testid="settings-nav-appearance"'));
		assert.ok(html.includes('data-testid="settings-nav-keyboard"'));
		for (const id of ["keys", "agent", "graph", "waffle", "study", "documents", "calendar", "ml", "remote", "general"]) {
			assert.ok(
				!html.includes(`data-testid="settings-nav-${id}"`),
				`${id} is hidden from the guest`,
			);
		}
		// The default landing section is "keys" (the provider's first-run
		// deep-link default) — the clamp lands the guest on appearance
		// instead, for BOTH the highlight and the content.
		assert.ok(tagOf(html, "settings-nav-appearance").includes('aria-current="true"'));
	});

	it("a deep link to a hidden section (initialSection) clamps to appearance", () => {
		const html = renderToStaticMarkup(
			<GuestModeProvider value={true}>
				<SettingsDialogBody onClose={() => {}} initialSection="remote" />
			</GuestModeProvider>,
		);
		assert.ok(tagOf(html, "settings-nav-appearance").includes('aria-current="true"'));
		// No guest section is highlighted as Devices — the nav never lies.
		assert.ok(!html.includes('data-testid="settings-nav-remote"'));
		assert.ok(tagOf(html, "settings-nav-keyboard").includes('aria-current="false"'));
	});

	it("a guest deep link to keyboard stays on keyboard (a visible id passes)", () => {
		const html = renderToStaticMarkup(
			<GuestModeProvider value={true}>
				<SettingsDialogBody onClose={() => {}} initialSection="keyboard" />
			</GuestModeProvider>,
		);
		assert.ok(tagOf(html, "settings-nav-keyboard").includes('aria-current="true"'));
		assert.ok(tagOf(html, "settings-nav-appearance").includes('aria-current="false"'));
	});

	it("non-guest: the full eleven-section nav is intact (value={false})", () => {
		const html = renderToStaticMarkup(
			<GuestModeProvider value={false}>
				<SettingsDialogBody onClose={() => {}} />
			</GuestModeProvider>,
		);
		for (const id of ["keys", "agent", "appearance", "graph", "waffle", "study", "documents", "calendar", "remote", "keyboard", "general"]) {
			assert.ok(html.includes(`data-testid="settings-nav-${id}"`), id);
		}
		assert.ok(tagOf(html, "settings-nav-keys").includes('aria-current="true"'));
	});
});

describe("ModeBadge under guest mode (SSR)", () => {
	it("guest: the amber Guest session pill renders (no query params needed)", () => {
		const html = renderToStaticMarkup(
			<GuestModeProvider value={true}>
				<ModeBadge />
			</GuestModeProvider>,
		);
		assert.ok(html.includes('data-testid="mode-badge-guest"'));
		assert.ok(html.includes("Guest session"));
		// Distinct from the host/local pair: amber ink + amber dot.
		assert.ok(html.includes("text-amber-500"));
		assert.ok(html.includes("bg-amber-500"));
	});

	it("non-guest: no guest pill — the badge stays dark until the shell params land", () => {
		const html = renderToStaticMarkup(
			<GuestModeProvider value={false}>
				<ModeBadge />
			</GuestModeProvider>,
		);
		assert.ok(!html.includes("mode-badge-guest"));
		assert.ok(!html.includes("Guest session"));
	});
});
