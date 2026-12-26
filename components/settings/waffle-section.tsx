"use client";

/**
 * Settings → Waffle (segment 16.3, design §8.4 C4, §8.2 R8, §8.3, §12.3).
 *
 * Replaces segment 06's stub. The section edits the six keys the owner can
 * meaningfully choose today:
 *
 *   Capture     — smart dates, the default capture kind;
 *   Reminders   — the automatic-reminder offset, the snooze default, the
 *                 quiet-hours window (and whether P1 rings through it);
 *   Today       — the weekly resurfacing card on/off.
 *
 * WRITE SEAM: the `waffle` settings section is not a registered
 * `PUT /api/settings/[section]`, so the READ is the generic
 * `GET /api/settings` record (resolved with the browser-safe
 * `resolveWaffle`) and the WRITE is `PATCH /api/waffle/insights/settings`,
 * the segment's own route through the same settings record — exactly the
 * Calendar section's precedent. Recorded as a wave deviation.
 *
 * Controls are the house kit (`controls.tsx`): groups, rows, the switch, the
 * thin select, commit-on-blur inputs. No new settings pattern, no gold, no
 * focus decoration of its own.
 */

import { useCallback, useEffect, useState } from "react";
import {
	resolveWaffle,
	type ResolvedWaffleSettings,
	type UserSettings,
	type WaffleCaptureKind,
} from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { CommitInput, SettingsGroup, SettingsRow, ThinSelect, Toggle } from "./controls.tsx";

const RECORD_URL = "/api/settings";
const WRITE_URL = "/api/waffle/insights/settings";
const LOAD_ERROR = "Couldn’t read the Waffle settings.";
const SAVE_ERROR = "Couldn’t save that setting.";

/** The parser's kinds, labelled for the select (settings.ts owns the union). */
const CAPTURE_KINDS: readonly { value: WaffleCaptureKind; label: string }[] = [
	{ value: "capture", label: "Capture" },
	{ value: "solution", label: "Solution" },
	{ value: "preference", label: "Preference" },
	{ value: "note", label: "Note" },
	{ value: "win", label: "Win" },
];

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The one write's answer: the server's resolved settings, or the message a
 *  failed PATCH gave (never a silent success). Segment 26.6 dispatches
 *  `notifySettingsSaved("waffle")` here, and only after `response.ok`. */
export type WaffleSaveResult =
	| { ok: true; settings: ResolvedWaffleSettings | null }
	| { ok: false; error: string };

/**
 * PATCH one Waffle setting and announce it (task 26.6).
 *
 * Factored out of the component so the signal is testable without a DOM:
 * the writer dispatches exactly when the route accepted the write, so the
 * section's own surfaces re-read without a reload (the other sections'
 * contract). A failed write notifies nothing.
 */
export async function saveWaffleSettings(
	patch: object,
	fetchImpl: typeof fetch = fetch,
): Promise<WaffleSaveResult> {
	try {
		const response = await fetchImpl(WRITE_URL, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(patch),
		});
		const body = (await response.json().catch(() => null)) as
			| (ResolvedWaffleSettings & { error?: string })
			| null;
		if (!response.ok) return { ok: false, error: body?.error ?? SAVE_ERROR };
		notifySettingsSaved("waffle");
		return { ok: true, settings: body };
	} catch {
		return { ok: false, error: SAVE_ERROR };
	}
}

export function WaffleSection() {
	const [waffle, setWaffle] = useState<ResolvedWaffleSettings | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		fetch(RECORD_URL, { cache: "no-store" })
			.then((response) =>
				response.ok ? response.json() : Promise.reject(new Error(String(response.status))),
			)
			.then((body: { settings?: UserSettings | null }) => {
				if (cancelled) return;
				setWaffle(resolveWaffle(body.settings ?? null));
			})
			.catch(() => {
				if (!cancelled) setError(LOAD_ERROR);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	/** One writer for the section: PATCH one key, take the server's resolved
	 *  answer (so clamps show in this same interaction), and let the signal
	 *  tell every other reader (task 26.6). */
	const write = useCallback(async (patch: object): Promise<void> => {
		setError(null);
		const result = await saveWaffleSettings(patch);
		if (!result.ok) {
			setError(result.error);
			return;
		}
		if (result.settings !== null) setWaffle(result.settings);
	}, []);

	if (waffle === null) {
		return <p className="text-xs text-muted-foreground/70">{error ?? "Loading settings…"}</p>;
	}

	const commitNumber = (
		value: string,
		min: number,
		max: number,
		key: "defaultReminderOffsetMin" | "snoozeDefaultMin",
		label: string,
	): void => {
		const number = Number(value);
		if (!Number.isInteger(number) || number < min || number > max) {
			setError(`${label} must be a whole number between ${min} and ${max}.`);
			return;
		}
		void write({ [key]: number });
	};

	const commitQuiet = (field: "from" | "to", value: string): void => {
		if (!CLOCK.test(value)) {
			setError("Quiet hours are HH:MM.");
			return;
		}
		void write({ quietHours: { ...waffle.quietHours, [field]: value } });
	};

	return (
		<>
			<SettingsGroup label="Capture">
				<SettingsRow
					label="Smart dates"
					hint="Read dates and times in the capture box; off leaves the words in the title."
				>
					<Toggle
						checked={waffle.smartDates}
						label="Smart dates"
						onChange={(next) => void write({ smartDates: next })}
					/>
				</SettingsRow>
				<SettingsRow label="Default capture kind" hint="What a bare capture becomes.">
					<ThinSelect
						value={waffle.defaultCaptureKind}
						ariaLabel="Default capture kind"
						testid="waffle-capture-kind"
						onChange={(next) => void write({ defaultCaptureKind: next as WaffleCaptureKind })}
					>
						{CAPTURE_KINDS.map((kind) => (
							<option key={kind.value} value={kind.value}>
								{kind.label}
							</option>
						))}
					</ThinSelect>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="Reminders">
				<SettingsRow
					label="Reminder ahead"
					hint="Minutes before a due time. 0 turns automatic reminders off."
				>
					<CommitInput
						type="number"
						value={String(waffle.defaultReminderOffsetMin)}
						ariaLabel="Default reminder offset in minutes"
						testid="waffle-reminder-offset"
						onCommit={(next) =>
							commitNumber(next, 0, 1440, "defaultReminderOffsetMin", "Reminder ahead")
						}
					/>
				</SettingsRow>
				<SettingsRow label="Snooze" hint="Minutes the snooze button adds.">
					<CommitInput
						type="number"
						value={String(waffle.snoozeDefaultMin)}
						ariaLabel="Default snooze in minutes"
						testid="waffle-snooze"
						onCommit={(next) => commitNumber(next, 1, 1440, "snoozeDefaultMin", "Snooze")}
					/>
				</SettingsRow>
				<SettingsRow label="Quiet hours" hint="Reminders inside the window wait for its end.">
					<div className="flex items-center gap-1">
						<CommitInput
							value={waffle.quietHours.from}
							ariaLabel="Quiet hours start"
							testid="waffle-quiet-from"
							onCommit={(next) => commitQuiet("from", next)}
						/>
						<span className="text-xs text-muted-foreground/60">to</span>
						<CommitInput
							value={waffle.quietHours.to}
							ariaLabel="Quiet hours end"
							testid="waffle-quiet-to"
							onCommit={(next) => commitQuiet("to", next)}
						/>
					</div>
				</SettingsRow>
				<SettingsRow label="Priority 1 rings through" hint="A P1 reminder ignores quiet hours.">
					<Toggle
						checked={waffle.quietHours.p1Exempt}
						label="Priority 1 exempt"
						onChange={(next) =>
							void write({ quietHours: { ...waffle.quietHours, p1Exempt: next } })
						}
					/>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="Today">
				<SettingsRow
					label="Resurfacing card"
					hint="Three old entries on Mondays and Thursdays. Never the same one twice in two weeks."
				>
					<Toggle
						checked={waffle.resurfaceCard}
						label="Resurfacing card"
						onChange={(next) => void write({ resurfaceCard: next })}
					/>
				</SettingsRow>
			</SettingsGroup>

			{error !== null ? (
				<p data-testid="waffle-settings-error" className="text-xs text-muted-foreground">
					{error}
				</p>
			) : null}
		</>
	);
}
