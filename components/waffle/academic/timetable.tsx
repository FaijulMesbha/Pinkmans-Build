/**
 * THE TIMETABLE (segment 14, task 14.2; design §8.6, §12.3).
 *
 * A 7 × 12 grid: Monday–Sunday columns, 07:00–19:00 rows (48 px per hour,
 * the 4 px rhythm). A block is positioned by MINUTES, not by grid-cell
 * snapping — `timetablePlacement` converts an ISO weekday + start/end
 * minutes into a column and a percentage top/height, so a 09:20 class sits
 * a third into its hour and a 45-minute lab is exactly 6.25% tall.
 *
 * Today's column carries the one allowed gold marker: a 6 px dot in the
 * header (design §12.2 — today's date marker). Blocks are READ-ONLY and
 * open their course; the grid scrolls horizontally at 390 px.
 *
 * The geometry is pure and exported (`timetablePlacement`, `todayWeekday`)
 * so the pins prove rows/columns without a DOM.
 */

import Link from "next/link";
import type { ClassBlock, Course } from "@/src/core";
import { VIEW_TIME_ZONE } from "@/src/core";

/** 07:00 in minutes from midnight. */
export const TIMETABLE_START_MIN = 7 * 60;
/** 19:00 — the grid ends here. */
export const TIMETABLE_END_MIN = 19 * 60;
/** 12 hours of rows. */
export const TIMETABLE_HOURS = (TIMETABLE_END_MIN - TIMETABLE_START_MIN) / 60;
/** One row's height; 48 px is a 4 px multiple. */
export const TIMETABLE_HOUR_HEIGHT = 48;
/** ISO weekday order (1 = Monday). */
export const TIMETABLE_DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

const DAYS = TIMETABLE_DAY_LABELS.length;
const SPAN_MIN = TIMETABLE_END_MIN - TIMETABLE_START_MIN;

/** Percentages land in markup at 3 decimals — no float noise in the style. */
function round3(value: number): number {
	return Math.round(value * 1000) / 1000;
}

/** ISO weekday 1–7 → the grid's 1-based column (wrapped, never clamped). */
export function timetableColumn(weekday: number): number {
	if (!Number.isFinite(weekday)) return 1;
	const whole = Math.trunc(weekday);
	return ((((whole - 1) % DAYS) + DAYS) % DAYS) + 1;
}

/** A minute in the grid's window → its percentage from the top (clamped). */
export function minutePercent(minute: number): number {
	const clamped = Math.min(TIMETABLE_END_MIN, Math.max(TIMETABLE_START_MIN, minute));
	return round3(((clamped - TIMETABLE_START_MIN) / SPAN_MIN) * 100);
}

export interface TimetablePlacement {
	/** The 1-based day column. */
	column: number;
	/** Percentage from the grid's top edge. */
	topPct: number;
	/** Percentage of the grid's height. */
	heightPct: number;
}

/** One block's position; start/end are clamped into the visible window. */
export function timetablePlacement(
	block: Pick<ClassBlock, "weekday" | "startMin" | "endMin">,
): TimetablePlacement {
	const start = Math.min(TIMETABLE_END_MIN, Math.max(TIMETABLE_START_MIN, block.startMin));
	const end = Math.min(TIMETABLE_END_MIN, Math.max(start, block.endMin));
	return {
		column: timetableColumn(block.weekday),
		topPct: minutePercent(start),
		heightPct: round3(((end - start) / SPAN_MIN) * 100),
	};
}

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** Today's ISO weekday (1 = Monday) in the owner's zone. Pure. */
export function todayWeekday(now: Date, timeZone = VIEW_TIME_ZONE): number {
	const short = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(now);
	const index = WEEKDAY_SHORT.indexOf(short as (typeof WEEKDAY_SHORT)[number]);
	return index === -1 ? 1 : index === 0 ? 7 : index;
}

function hourLabel(hour: number): string {
	return `${String(TIMETABLE_START_MIN / 60 + hour).padStart(2, "0")}:00`;
}

export interface TimetableProps {
	blocks: readonly ClassBlock[];
	courses?: readonly Course[];
	now?: Date;
	timeZone?: string;
}

export function Timetable({
	blocks,
	courses = [],
	now = new Date(),
	timeZone = VIEW_TIME_ZONE,
}: TimetableProps) {
	const today = todayWeekday(now, timeZone);
	const byCourse = new Map(courses.map((course) => [course.id, course]));
	const gridHeight = TIMETABLE_HOURS * TIMETABLE_HOUR_HEIGHT;

	return (
		<div data-testid="timetable" className="overflow-x-auto">
			<div className="min-w-[640px]">
				<div
					className="grid border-b border-border/60 pb-1"
					style={{ gridTemplateColumns: `3rem repeat(${DAYS}, minmax(0, 1fr))` }}
				>
					<span aria-hidden="true" />
					{TIMETABLE_DAY_LABELS.map((label, index) => (
						<span
							key={label}
							data-testid={`timetable-day-${index + 1}`}
							className="flex items-center justify-center gap-1 font-mono text-[10px] uppercase tracking-widest text-muted-foreground"
						>
							{label}
							{today === index + 1 ? (
								<span
									data-testid="timetable-today"
									aria-label="Today"
									className="inline-block size-1.5 rounded-full bg-lh-gold"
								/>
							) : null}
						</span>
					))}
				</div>

				<div
					className="grid"
					style={{
						gridTemplateColumns: `3rem repeat(${DAYS}, minmax(0, 1fr))`,
						height: gridHeight,
					}}
				>
					<div className="relative" style={{ height: gridHeight }}>
						{Array.from({ length: TIMETABLE_HOURS }, (_, hour) => (
							<span
								key={hour}
								className="absolute left-0 pr-1 font-mono text-[10px] leading-none text-muted-foreground/50"
								style={{ top: hour * TIMETABLE_HOUR_HEIGHT }}
							>
								{hourLabel(hour)}
							</span>
						))}
					</div>

					{TIMETABLE_DAY_LABELS.map((label, index) => (
						<div
							key={label}
							data-testid={`timetable-column-${index + 1}`}
							className="relative border-l border-border/40"
							style={{ height: gridHeight }}
						>
							<div aria-hidden="true" className="absolute inset-0 flex flex-col">
								{Array.from({ length: TIMETABLE_HOURS }, (_, hour) => (
									<div
										key={hour}
										className="border-t border-border/20"
										style={{ height: TIMETABLE_HOUR_HEIGHT }}
									/>
								))}
							</div>
							{blocks
								.filter((block) => timetablePlacement(block).column === index + 1)
								.map((block) => {
									const placement = timetablePlacement(block);
									const course = byCourse.get(block.courseId);
									return (
										<Link
											key={block.id}
											href={`/academic/${block.courseId}`}
											data-testid="timetable-block"
											data-block-id={block.id}
											aria-label={`${course?.code ?? "Course"} ${block.kind ?? "class"} — open course`}
											className="absolute inset-x-1 z-10 min-h-5 overflow-hidden rounded-sm border-l-[3px] bg-accent/70 px-1 py-0.5 transition-colors hover:bg-accent"
											style={{
												top: `${placement.topPct}%`,
												height: `${placement.heightPct}%`,
												borderLeftColor: course?.color ?? "var(--border)",
											}}
										>
											<span className="block truncate font-mono text-[10px] uppercase tracking-wider text-foreground">
												{course?.code ?? "Course"}
											</span>
											<span className="block truncate font-mono text-[9px] text-muted-foreground">
												{block.room ?? block.kind ?? ""}
											</span>
										</Link>
									);
								})}
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
