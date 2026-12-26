"use client";

/**
 * THE REMINDERS EDITOR (segment 10, design §8.2, §8.4) — the task drawer's
 * reminders list in human words ("30 min before", "at 17:00", "every day"),
 * with one-tap presets and an absolute picker.
 *
 * Each add/remove is its own row write (`POST`/`DELETE /api/waffle/reminders`)
 * because a reminder IS a row, not a task field — the drawer's
 * save-once-on-close law covers the task fields only. The human text is the
 * pure `reminderHumanText` from the core view model; a second spelling of
 * "offset" never reaches the screen.
 *
 * Presentational: the caller owns the wire (the surface builds the body from
 * `reminderCreateBody` and sends it).
 */

import { XIcon } from "lucide-react";
import { VIEW_TIME_ZONE, localInstant, reminderHumanText } from "@/src/core";
import type { Reminder } from "@/src/core";

/** The presets, in the order the design's R1 factory implies (30 min). */
export interface ReminderPreset {
	label: string;
	offsetMin: number;
}

export const REMINDER_PRESETS: readonly ReminderPreset[] = [
	{ label: "At due time", offsetMin: 0 },
	{ label: "10 min before", offsetMin: 10 },
	{ label: "30 min before", offsetMin: 30 },
	{ label: "1 h before", offsetMin: 60 },
	{ label: "2 h before", offsetMin: 120 },
	{ label: "1 day before", offsetMin: 1440 },
];

/** A reminder the user is adding, before it becomes a row. */
export type ReminderDraft =
	| { kind: "relative"; offsetMin: number }
	| { kind: "absolute"; day: string; clock: string };

/** The body `POST /api/waffle/reminders` takes (design §13). */
export interface ReminderBody {
	taskId: string;
	kind: "relative" | "absolute";
	offsetMin?: number;
	triggerAt?: string;
}

/** Build one route body from a draft; null when the absolute time is junk. */
export function reminderCreateBody(
	taskId: string,
	draft: ReminderDraft,
	timeZone = VIEW_TIME_ZONE,
): ReminderBody | null {
	if (draft.kind === "relative") {
		return { taskId, kind: "relative", offsetMin: draft.offsetMin };
	}
	const triggerAt = localInstant(draft.day, draft.clock, timeZone);
	if (triggerAt === null) return null;
	return { taskId, kind: "absolute", triggerAt };
}

/** The preset button's body. */
export function reminderPresetBody(
	taskId: string,
	preset: ReminderPreset,
	timeZone = VIEW_TIME_ZONE,
): ReminderBody | null {
	return reminderCreateBody(taskId, { kind: "relative", offsetMin: preset.offsetMin }, timeZone);
}

export function ReminderEditor({
	taskId,
	reminders,
	now = new Date(),
	timeZone = VIEW_TIME_ZONE,
	canScheduleRelative = true,
	onAdd,
	onRemove,
}: {
	taskId: string;
	reminders: readonly Reminder[];
	now?: Date;
	timeZone?: string;
	/** A "30 min before" reminder is anchored to the DUE time. Without one
	 *  the store writes `nextFireAt: null` and it can never fire, so the
	 *  offset presets are disabled with the reason instead of looking live. */
	canScheduleRelative?: boolean;
	onAdd?: (body: ReminderBody) => void;
	onRemove?: (reminderId: string) => void;
}) {
	const addPreset = (preset: ReminderPreset) => {
		const body = reminderPresetBody(taskId, preset, timeZone);
		if (body !== null) onAdd?.(body);
	};

	return (
		<div data-testid="reminder-editor" className="flex flex-col gap-1">
			{reminders.length === 0 ? (
				<p className="text-xs text-muted-foreground/60">No reminders.</p>
			) : (
				<ul className="flex flex-col">
					{reminders.map((reminder) => (
						<li
							key={reminder.id}
							data-testid="reminder-row"
							data-kind={reminder.kind}
							className="flex min-h-8 items-center gap-2"
						>
							<span className="font-mono text-xs text-muted-foreground">
								{reminderHumanText(reminder, { now, timeZone })}
							</span>
							{!reminder.enabled ? (
								<span className="text-[11px] uppercase tracking-wider text-muted-foreground/50">off</span>
							) : null}
							<button
								type="button"
								data-testid="reminder-remove"
								aria-label="Remove reminder"
								onClick={() => onRemove?.(reminder.id)}
								className="ml-auto rounded-sm p-1 text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
							>
								<XIcon className="size-3" />
							</button>
						</li>
					))}
				</ul>
			)}

			{onAdd === undefined ? (
				<p data-testid="reminder-readonly" className="text-[11px] text-muted-foreground/50">
					Reminders can be removed here, but not added on this screen.
				</p>
			) : (
				<details data-testid="reminder-add" className="text-xs">
					<summary className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground">
						Add reminder
					</summary>
					<div className="mt-1 flex flex-col gap-1">
						<div className="flex flex-wrap gap-1">
							{REMINDER_PRESETS.map((preset) => (
								<button
									key={preset.offsetMin}
									type="button"
									data-testid={`reminder-preset-${preset.offsetMin}`}
									disabled={!canScheduleRelative}
									title={
										canScheduleRelative
											? undefined
											: "Set a due date first — a before-due reminder needs one"
									}
									onClick={() => addPreset(preset)}
									className="rounded-sm border border-border/60 px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
								>
									{preset.label}
								</button>
							))}
						</div>
						{canScheduleRelative ? null : (
							<p data-testid="reminder-needs-due" className="text-[11px] text-muted-foreground/60">
								Set a due date first: “before” reminders count back from it.
							</p>
						)}
						<form
							data-testid="reminder-absolute-form"
							className="flex items-center gap-1"
							onSubmit={(event) => {
								event.preventDefault();
								const raw = new FormData(event.currentTarget).get("at");
								if (typeof raw !== "string") return;
								const [day = "", clock = ""] = raw.split("T");
								if (day === "" || clock === "") return;
								const body = reminderCreateBody(taskId, { kind: "absolute", day, clock }, timeZone);
								if (body !== null) onAdd?.(body);
							}}
						>
							<input
								type="datetime-local"
								name="at"
								data-testid="reminder-absolute-at"
								aria-label="Reminder time"
								className="lh-input min-w-0 flex-1 rounded-sm bg-transparent px-1.5 py-0.5 font-mono text-xs text-foreground"
							/>
							<button
								type="submit"
								data-testid="reminder-absolute-add"
								className="rounded-sm border border-border/60 px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								Add at
							</button>
						</form>
						</div>
					</details>
				)}
			</div>
		);
}
