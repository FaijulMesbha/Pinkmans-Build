"use client";

/**
 * THE CAPTURE TYPE CHIPS (segment 06, design §8.1 step 3, §8.4).
 *
 * Five labels, one meaning each — `Task · Solution · Preference · Note ·
 * Win`. "Task" is the `capture` kind with the explicit chip on: the server
 * treats an explicit capture chip as "this is work" and still needs a
 * temporal token before it creates the task row (segment 05's classify).
 * Clicking the selected chip again releases it, which is how a user gets
 * back to auto-detect after tapping one by accident.
 *
 * Presentational: the dialog owns the value. Segment 10's quick add reuses
 * the same chip row so the two capture surfaces cannot drift.
 */

import { cn } from "@/lib/utils";
import type { EntryKind } from "@/src/core";

export interface CaptureChip {
	value: EntryKind;
	label: string;
}

/** The chip row, in the owner's order. `capture` reads "Task" — the chip is
 *  the intent, the kind is the record. */
export const CAPTURE_CHIPS: readonly CaptureChip[] = [
	{ value: "capture", label: "Task" },
	{ value: "solution", label: "Solution" },
	{ value: "preference", label: "Preference" },
	{ value: "note", label: "Note" },
	{ value: "win", label: "Win" },
];

export function TypeChips({
	value,
	onChange,
}: {
	value: EntryKind | null;
	onChange: (next: EntryKind | null) => void;
}) {
	return (
		<div
			role="group"
			aria-label="Capture type"
			data-testid="capture-chips"
			className="flex flex-wrap items-center gap-1"
		>
			{CAPTURE_CHIPS.map((chip) => {
				const selected = value === chip.value;
				return (
					<button
						key={chip.value}
						type="button"
						data-testid={`capture-chip-${chip.value}`}
						aria-pressed={selected}
						onClick={() => onChange(selected ? null : chip.value)}
						className={cn(
							"rounded-sm border px-2 py-0.5 text-xs uppercase tracking-wider transition-colors",
							selected
								? "border-border bg-accent text-foreground"
								: "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
						)}
					>
						{chip.label}
					</button>
				);
			})}
		</div>
	);
}
