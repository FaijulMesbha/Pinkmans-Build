/**
 * Segment 02 · task 02.4 — the `waffle` settings block (design §7.5).
 *
 * settings.ts is a pure module (no node imports, no path binding), so this
 * test needs no LH_DATA_DIR. It pins the four things the delta-record law
 * promises: factory defaults resolve, a partial record merges over them, bad
 * values clamp/drop instead of throwing, and unknown keys survive a
 * sanitize→write round trip (a newer record must not be destroyed by an
 * older app).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	FACTORY_SETTINGS,
	resolveWaffle,
	sanitizeUserSettings,
	sanitizeWaffle,
	type UserSettings,
} from "../src/core/settings.ts";

const sanitize = (raw: unknown): UserSettings => {
	const record = sanitizeUserSettings(raw);
	assert.ok(record, "the sanitizer accepts a JSON object");
	return record;
};

describe("FACTORY_SETTINGS.waffle", () => {
	it("is exactly the design §7.5 block (plus the later-wave keys)", () => {
		assert.deepEqual(FACTORY_SETTINGS.waffle, {
			smartDates: true,
			defaultCaptureKind: "capture",
			defaultReminderOffsetMin: 30,
			snoozeDefaultMin: 10,
			quietHours: { from: "23:00", to: "07:00", p1Exempt: true },
			mirrorRemindersToGcal: true,
			calendarId: null,
			gcalOwnerEmail: null,
			embedding: { provider: null, model: null },
			cloudAssist: { enabled: false, dailyTokenBudget: 50000 },
			resurfaceCard: true,
		});
	});
});

describe("resolveWaffle()", () => {
	it("resolves a null record (first boot) to the factory block", () => {
		assert.deepEqual(resolveWaffle(null), FACTORY_SETTINGS.waffle);
	});

	it("resolves an old record with no waffle section to the factory block", () => {
		const old = sanitize({ version: 1, general: { autoUpdate: false } });
		assert.deepEqual(resolveWaffle(old), FACTORY_SETTINGS.waffle);
	});

	it("merges a partial record over the factory (explicit values win)", () => {
		const record = sanitize({
			version: 1,
			waffle: {
				smartDates: false,
				defaultCaptureKind: "note",
				snoozeDefaultMin: 25,
				quietHours: { from: "22:30" },
				embedding: { provider: "openai", model: "text-embedding-3-small" },
				cloudAssist: { enabled: true },
			},
		});
		const waffle = resolveWaffle(record);

		assert.equal(waffle.smartDates, false);
		assert.equal(waffle.defaultCaptureKind, "note");
		assert.equal(waffle.snoozeDefaultMin, 25);
		assert.deepEqual(waffle.quietHours, { from: "22:30", to: "07:00", p1Exempt: true });
		assert.deepEqual(waffle.embedding, { provider: "openai", model: "text-embedding-3-small" });
		assert.equal(waffle.cloudAssist.enabled, true);
		assert.equal(
			waffle.cloudAssist.dailyTokenBudget,
			FACTORY_SETTINGS.waffle.cloudAssist.dailyTokenBudget,
		);
	});

	it("keeps an explicit null calendarId instead of treating it as absent", () => {
		const record = sanitize({
			version: 1,
			waffle: { calendarId: null, gcalOwnerEmail: "owner@example.com" },
		});
		const waffle = resolveWaffle(record);
		assert.equal(waffle.calendarId, null);
		assert.equal(waffle.gcalOwnerEmail, "owner@example.com");
	});

	it("returns only known, fully concrete keys", () => {
		const record = sanitize({ version: 1, waffle: { futureKnob: 7 } });
		const waffle = resolveWaffle(record) as unknown as Record<string, unknown>;
		assert.equal(waffle.futureKnob, undefined, "unknown nested keys do not resolve");
		assert.deepEqual(Object.keys(waffle).sort(), [
			"calendarId",
			"cloudAssist",
			"defaultCaptureKind",
			"defaultReminderOffsetMin",
			"embedding",
			"gcalOwnerEmail",
			"mirrorRemindersToGcal",
			"quietHours",
			"resurfaceCard",
			"smartDates",
			"snoozeDefaultMin",
		]);
	});
});

describe("numeric clamps", () => {
	it("clamps defaultReminderOffsetMin into 0–1440", () => {
		assert.equal(resolveWaffle(sanitize({ version: 1, waffle: { defaultReminderOffsetMin: -5 } })).defaultReminderOffsetMin, 0);
		assert.equal(resolveWaffle(sanitize({ version: 1, waffle: { defaultReminderOffsetMin: 99999 } })).defaultReminderOffsetMin, 1440);
		assert.equal(resolveWaffle(sanitize({ version: 1, waffle: { defaultReminderOffsetMin: 0 } })).defaultReminderOffsetMin, 0);
		assert.equal(resolveWaffle(sanitize({ version: 1, waffle: { defaultReminderOffsetMin: 17.9 } })).defaultReminderOffsetMin, 17);
	});

	it("clamps snoozeDefaultMin into 1–1440", () => {
		assert.equal(resolveWaffle(sanitize({ version: 1, waffle: { snoozeDefaultMin: 0 } })).snoozeDefaultMin, 1);
		assert.equal(resolveWaffle(sanitize({ version: 1, waffle: { snoozeDefaultMin: 99999 } })).snoozeDefaultMin, 1440);
	});

	it("clamps cloudAssist.dailyTokenBudget into 0–1_000_000", () => {
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { cloudAssist: { dailyTokenBudget: -1 } } }))
				.cloudAssist.dailyTokenBudget,
			0,
		);
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { cloudAssist: { dailyTokenBudget: 5_000_000 } } }))
				.cloudAssist.dailyTokenBudget,
			1_000_000,
		);
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { cloudAssist: { dailyTokenBudget: 50.9 } } }))
				.cloudAssist.dailyTokenBudget,
			50,
		);
	});

	it("drops a wrong-typed or non-finite number to the factory default", () => {
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { defaultReminderOffsetMin: "30" } })).defaultReminderOffsetMin,
			FACTORY_SETTINGS.waffle.defaultReminderOffsetMin,
		);
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { snoozeDefaultMin: Number.NaN } })).snoozeDefaultMin,
			FACTORY_SETTINGS.waffle.snoozeDefaultMin,
		);
	});
});

describe("quiet hours", () => {
	const quiet = (from: unknown, to: unknown) =>
		resolveWaffle(sanitize({ version: 1, waffle: { quietHours: { from, to } } })).quietHours;

	it("normalises a clock value to HH:MM", () => {
		assert.deepEqual(quiet("7:5", "18:2"), {
			from: "07:05",
			to: "18:02",
			p1Exempt: true,
		});
	});

	it("drops an out-of-range or malformed clock to the factory value", () => {
		assert.equal(quiet("25:00", "07:00").from, FACTORY_SETTINGS.waffle.quietHours.from);
		assert.equal(quiet("12:60", "07:00").from, FACTORY_SETTINGS.waffle.quietHours.from);
		assert.equal(quiet("23:00:00", "07:00").from, FACTORY_SETTINGS.waffle.quietHours.from);
		assert.equal(quiet("nope", 7).from, FACTORY_SETTINGS.waffle.quietHours.from);
		assert.equal(quiet("nope", 7).to, FACTORY_SETTINGS.waffle.quietHours.to);
	});

	it("keeps p1Exempt as a strict boolean", () => {
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { quietHours: { p1Exempt: false } } })).quietHours
				.p1Exempt,
			false,
		);
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { quietHours: { p1Exempt: "no" } } })).quietHours
				.p1Exempt,
			FACTORY_SETTINGS.waffle.quietHours.p1Exempt,
		);
	});

	it("drops a non-object quietHours section", () => {
		assert.deepEqual(
			resolveWaffle(sanitize({ version: 1, waffle: { quietHours: "23:00-07:00" } })).quietHours,
			FACTORY_SETTINGS.waffle.quietHours,
		);
	});
});

describe("typed fields", () => {
	it("accepts only the five capture kinds for defaultCaptureKind", () => {
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { defaultCaptureKind: "win" } })).defaultCaptureKind,
			"win",
		);
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { defaultCaptureKind: "banana" } })).defaultCaptureKind,
			FACTORY_SETTINGS.waffle.defaultCaptureKind,
		);
	});

	it("drops wrong-typed booleans to the factory defaults", () => {
		const waffle = resolveWaffle(
			sanitize({
				version: 1,
				waffle: {
					smartDates: "yes",
					mirrorRemindersToGcal: 1,
					resurfaceCard: null,
					cloudAssist: { enabled: "true" },
				},
			}),
		);
		assert.equal(waffle.smartDates, FACTORY_SETTINGS.waffle.smartDates);
		assert.equal(waffle.mirrorRemindersToGcal, FACTORY_SETTINGS.waffle.mirrorRemindersToGcal);
		assert.equal(waffle.resurfaceCard, FACTORY_SETTINGS.waffle.resurfaceCard);
		assert.equal(waffle.cloudAssist.enabled, FACTORY_SETTINGS.waffle.cloudAssist.enabled);
	});

	it("keeps a non-empty calendar id and a plausible owner email, else null", () => {
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { calendarId: "abc@group.calendar.google.com" } })).calendarId,
			"abc@group.calendar.google.com",
		);
		assert.equal(resolveWaffle(sanitize({ version: 1, waffle: { calendarId: "" } })).calendarId, null);
		assert.equal(resolveWaffle(sanitize({ version: 1, waffle: { calendarId: 42 } })).calendarId, null);
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { gcalOwnerEmail: "owner@example.com" } })).gcalOwnerEmail,
			"owner@example.com",
		);
		assert.equal(
			resolveWaffle(sanitize({ version: 1, waffle: { gcalOwnerEmail: "not-an-email" } })).gcalOwnerEmail,
			null,
		);
	});

	it("keeps an allowlisted embedding provider + model, else embeddings OFF", () => {
		const record = sanitize({
			version: 1,
			waffle: { embedding: { provider: "together", model: "  bge-large  " } },
		});
		assert.deepEqual(resolveWaffle(record).embedding, { provider: "together", model: "bge-large" });
		// A provider that cannot embed (zai has no embedding model) is dropped.
		assert.deepEqual(
			resolveWaffle(sanitize({ version: 1, waffle: { embedding: { provider: "zai", model: "x" } } })).embedding,
			{ provider: null, model: null },
		);
		// The pair is the unit: a provider without a model id resolves OFF.
		assert.deepEqual(
			sanitizeWaffle({ embedding: { provider: "openai" } }),
			{},
		);
	});
});

describe("sanitizeWaffle() / unknown-key preservation", () => {
	it("preserves unknown keys inside the waffle block and its subsections", () => {
		const record = sanitize({
			version: 1,
			waffle: {
				snoozeDefaultMin: 15,
				futureKnob: { a: 1 },
				cloudAssist: { futureBudget: true },
			},
		});
		const waffle = record.waffle as unknown as Record<string, unknown>;
		assert.deepEqual(waffle.futureKnob, { a: 1 });
		assert.deepEqual((waffle.cloudAssist as Record<string, unknown>).futureBudget, true);
		assert.equal(waffle.snoozeDefaultMin, 15);
	});

	it("preserves unknown TOP-LEVEL keys alongside the waffle block", () => {
		const record = sanitize({ version: 1, waffle: { smartDates: false }, futureSection: { x: 2 } });
		assert.deepEqual(record.futureSection, { x: 2 });
	});

	it("does not resurrect a known key that the sanitizer dropped", () => {
		const sanitized = sanitizeWaffle({ smartDates: "yes", defaultCaptureKind: "banana" });
		assert.equal("smartDates" in sanitized, false);
		assert.equal("defaultCaptureKind" in sanitized, false);
	});

	it("omits the section entirely when the stored value is not an object", () => {
		const record = sanitize({ version: 1, waffle: "not-a-section" });
		assert.equal("waffle" in record, false);
		assert.deepEqual(resolveWaffle(record), FACTORY_SETTINGS.waffle);
	});
});
