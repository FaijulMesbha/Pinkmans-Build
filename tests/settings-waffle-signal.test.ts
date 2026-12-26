/**
 * Segment 26 · task 26.6 — a Waffle settings save announces itself.
 *
 * The section's one writer dispatches `notifySettingsSaved("waffle")` after a
 * successful PATCH (the other sections' contract), so the capture/reminder/
 * today surfaces re-read without a reload. The signal's seam is a bare
 * EventTarget standing in for window — Node has no DOM, exactly as the
 * existing settings-signal test.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const realWindow = (globalThis as { window?: unknown }).window;
(globalThis as { window: unknown }).window = new EventTarget();

const { notifySettingsSaved, onSettingsSaved } = await import("../components/settings-signal.ts");
const { saveWaffleSettings } = await import("../components/settings/waffle-section.tsx");

afterEach(() => {
	(globalThis as { window: unknown }).window = realWindow ?? new EventTarget();
});

const WRITE_URL = "/api/waffle/insights/settings";

describe("SettingsSection accepts waffle (26.6)", () => {
	it("delivers the section like every other member", () => {
		const got: string[] = [];
		const off = onSettingsSaved((section) => got.push(section));
		notifySettingsSaved("waffle");
		notifySettingsSaved("models");
		off();
		assert.deepEqual(got, ["waffle", "models"]);
	});
});

describe("saveWaffleSettings dispatches only after a successful save (26.6)", () => {
	it("PATCHes the one route and announces waffle", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = (async (url: string, init: RequestInit = {}) => {
			calls.push({ url: String(url), init });
			return Response.json({ smartDates: false });
		}) as typeof fetch;

		const got: string[] = [];
		const off = onSettingsSaved((section) => got.push(section));
		const result = await saveWaffleSettings({ smartDates: false }, fetchImpl);
		off();

		assert.equal(result.ok, true);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.url, WRITE_URL);
		assert.equal(calls[0]?.init.method, "PATCH");
		assert.deepEqual(JSON.parse(String(calls[0]?.init.body)) as unknown, { smartDates: false });
		assert.deepEqual(got, ["waffle"]);
		if (result.ok) assert.deepEqual(result.settings, { smartDates: false });
	});

	it("a refused write notifies nothing", async () => {
		const fetchImpl = (async () =>
			Response.json({ error: "quiet hours are HH:MM" }, { status: 400 })) as unknown as typeof fetch;
		const got: string[] = [];
		const off = onSettingsSaved((section) => got.push(section));
		const result = await saveWaffleSettings({ smartDates: true }, fetchImpl);
		off();
		assert.equal(result.ok, false);
		if (!result.ok) assert.equal(result.error, "quiet hours are HH:MM");
		assert.deepEqual(got, []);
	});

	it("a thrown request notifies nothing", async () => {
		const fetchImpl = (async () => {
			throw new Error("offline");
		}) as unknown as typeof fetch;
		const got: string[] = [];
		const off = onSettingsSaved((section) => got.push(section));
		const result = await saveWaffleSettings({ smartDates: true }, fetchImpl);
		off();
		assert.equal(result.ok, false);
		assert.deepEqual(got, []);
	});
});
