"use client";

/**
 * THE COURSES LIST (segment 14, task 14.1; design §8.6, §12.1, §12.3).
 *
 * A term selector, then one row per course: the code in mono chrome, the
 * title in prose, the credits, the next deadline, and the 3 px course
 * colour rail — never a filled card (design §12.2's restraint). The
 * add-course affordance is a native `<details>` with a small inline form,
 * deliberately not a modal stack: one quiet disclosure, no overlay.
 *
 * `CourseList` is presentational (fixtures drive the render pins);
 * `AcademicSurface` is the one connected instance `/academic` mounts:
 * one fetch of terms + courses + the term's assessments, then
 * `waffle-changed` → refetch (notify-then-fetch, 250 ms trailing debounce)
 * and a reconnect resync, exactly like the other Waffle surfaces.
 *
 * Every empty state is one quiet line. `nextDeadline`/`deadlineLabel` are
 * pure and exported so the pins prove the row's date without a DOM.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { newOutboxKey } from "@/lib/outbox";
import { cn } from "@/lib/utils";
import { TopBar } from "@/components/top-bar";
import { useServerEvent, useServerResync } from "@/components/server-events";
import {
	VIEW_TIME_ZONE,
	humanDayLabel,
	localDayKey,
	type Assessment,
	type Course,
	type Term,
} from "@/src/core";

const TERMS_URL = "/api/waffle/academic/terms";
const COURSES_URL = "/api/waffle/academic/courses";
const ASSESSMENTS_URL = "/api/waffle/academic/assessments";

/** The inline form's payload; the colour stays null until a later surface
 *  offers one (the rail falls back to the hairline). */
export interface NewCourseInput {
	termId: string;
	code: string;
	title: string;
	instructor: string | null;
	credits: number | null;
}

/** Read one JSON endpoint, null on any failure (the caller keeps its last
 *  snapshot and shows an honest line on first load). */
async function readJson<T>(request: typeof fetch, url: string): Promise<T | null> {
	try {
		const response = await request(url, { cache: "no-store" });
		if (!response.ok) return null;
		return (await response.json()) as T;
	} catch {
		return null;
	}
}

/** The next assessment still ahead of the clock for one course. Due date
 *  order, ties broken by id so the row is deterministic. Pure. */
export function nextDeadline(
	courseId: string,
	assessments: readonly Assessment[],
	now: Date,
): Assessment | null {
	const cutoff = now.getTime();
	let best: Assessment | null = null;
	let bestDue = Number.POSITIVE_INFINITY;
	for (const assessment of assessments) {
		if (assessment.courseId !== courseId || assessment.dueAt === null) continue;
		// A settled row is no longer a deadline, even if its date is ahead.
		if (assessment.status === "graded" || assessment.status === "missing") continue;
		const due = Date.parse(assessment.dueAt);
		if (Number.isNaN(due) || due < cutoff) continue;
		if (due < bestDue || (due === bestDue && best !== null && assessment.id < best.id)) {
			best = assessment;
			bestDue = due;
		}
	}
	return best;
}

/** "Fri 6 Nov" in the owner's zone — never a raw ISO stamp. */
export function deadlineLabel(
	assessment: Assessment,
	now: Date,
	timeZone = VIEW_TIME_ZONE,
): string {
	if (assessment.dueAt === null) return "No date";
	return humanDayLabel(localDayKey(assessment.dueAt, timeZone), localDayKey(now, timeZone));
}

function deadlineText(
	assessment: Assessment | null,
	now: Date,
	timeZone: string,
): string {
	if (assessment === null) return "No deadlines";
	return `Next: ${deadlineLabel(assessment, now, timeZone)}`;
}

export interface CourseListProps {
	terms: readonly Term[];
	courses: readonly Course[];
	assessments?: readonly Assessment[];
	selectedTermId: string | null;
	now?: Date;
	timeZone?: string;
	onSelectTerm?: (termId: string) => void;
	onAddCourse?: (input: NewCourseInput) => void | Promise<void>;
}

export function CourseList({
	terms,
	courses,
	assessments = [],
	selectedTermId,
	now = new Date(),
	timeZone = VIEW_TIME_ZONE,
	onSelectTerm,
	onAddCourse,
}: CourseListProps) {
	const visible =
		selectedTermId === null
			? courses
			: courses.filter((course) => course.termId === selectedTermId);
	const canAdd = selectedTermId !== null && terms.length > 0;

	return (
		<div data-testid="course-list" className="flex flex-col gap-5">
			<div className="flex flex-wrap items-center gap-2">
				<label
					htmlFor="academic-term"
					className="text-[11px] uppercase tracking-widest text-muted-foreground/60"
				>
					Term
				</label>
				<select
					id="academic-term"
					data-testid="term-select"
					aria-label="Term"
					value={selectedTermId ?? ""}
					disabled={terms.length === 0}
					onChange={(event) => onSelectTerm?.(event.target.value)}
					className="lh-input rounded-sm bg-transparent px-1.5 py-1 text-xs text-foreground disabled:opacity-50"
				>
					{terms.length === 0 ? <option value="">No terms yet.</option> : null}
					{terms.map((term) => (
						<option key={term.id} value={term.id}>
							{term.name}
						</option>
					))}
				</select>
			</div>

			{terms.length === 0 ? (
				<p className="px-2 py-6 text-xs text-muted-foreground/60">No terms yet.</p>
			) : visible.length === 0 ? (
				<p className="px-2 py-6 text-xs text-muted-foreground/60">No courses yet.</p>
			) : (
				<ul className="flex flex-col gap-1">
					{visible.map((course) => {
						const next = nextDeadline(course.id, assessments, now);
						return (
							<li key={course.id} data-testid="course-row" data-course-id={course.id}>
								<Link
									href={`/academic/${course.id}`}
									className={cn(
										"flex min-h-11 flex-wrap items-baseline gap-x-3 gap-y-1 border-l-[3px] py-2 pl-2 pr-2 transition-colors hover:bg-accent/60",
										course.color === null ? "border-l-border" : undefined,
									)}
									style={
										course.color === null ? undefined : { borderLeftColor: course.color }
									}
								>
									<span
										data-testid="course-code"
										className="font-mono text-xs uppercase tracking-wider text-foreground"
									>
										{course.code}
									</span>
									<span className="font-prose text-sm text-foreground">{course.title}</span>
									{course.credits !== null ? (
										<span className="font-mono text-[11px] text-muted-foreground">
											{course.credits} cr
										</span>
									) : null}
									<span
										data-testid="course-deadline"
										className="ml-auto font-mono text-[11px] text-muted-foreground"
									>
										{deadlineText(next, now, timeZone)}
									</span>
								</Link>
							</li>
						);
					})}
				</ul>
			)}

			<details data-testid="add-course" className="border-t border-border/60 pt-3">
				<div className="flex flex-wrap items-baseline gap-x-3">
					<summary className="w-fit cursor-pointer list-none text-xs uppercase tracking-widest text-muted-foreground transition-colors hover:text-foreground">
						+ Add course
					</summary>
					{canAdd ? null : (
						<span data-testid="add-course-hint" className="text-xs text-muted-foreground/60">
							Add a term first — a course belongs to one.
						</span>
					)}
				</div>
				<form
					className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (!canAdd) return;
						const data = new FormData(event.currentTarget);
						const code = String(data.get("code") ?? "").trim();
						const title = String(data.get("title") ?? "").trim();
						if (code === "" || title === "") return;
						const instructor = String(data.get("instructor") ?? "").trim();
						const creditsRaw = String(data.get("credits") ?? "").trim();
						const credits = creditsRaw === "" ? null : Number(creditsRaw);
						event.currentTarget.reset();
						void onAddCourse?.({
							termId: selectedTermId,
							code,
							title,
							instructor: instructor === "" ? null : instructor,
							credits: credits !== null && Number.isFinite(credits) ? credits : null,
						});
					}}
				>
					<input
						name="code"
						aria-label="Course code"
						placeholder="Code"
						className="lh-input rounded-sm border border-border bg-transparent px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground/50"
					/>
					<input
						name="title"
						aria-label="Course title"
						placeholder="Title"
						className="lh-input rounded-sm border border-border bg-transparent px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground/50 md:col-span-2"
					/>
					<input
						name="instructor"
						aria-label="Instructor"
						placeholder="Instructor (optional)"
						className="lh-input rounded-sm border border-border bg-transparent px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground/50 md:col-span-2"
					/>
					<input
						name="credits"
						aria-label="Credits"
						placeholder="Credits"
						inputMode="numeric"
						className="lh-input rounded-sm border border-border bg-transparent px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground/50"
					/>
					<button
						type="submit"
						data-testid="add-course-submit"
						disabled={!canAdd}
						className="rounded-sm border border-border px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-50 md:col-span-1"
					>
						Add
					</button>
				</form>
			</details>
		</div>
	);
}

/**
 * The connected `/academic` surface: the list plus the one page header.
 * Terms, courses and assessments load together; the selector filters
 * locally so choosing a term never round-trips.
 */
export function AcademicSurface({
	fetchImpl,
	now = new Date(),
}: {
	fetchImpl?: typeof fetch;
	now?: Date;
}) {
	const request = fetchImpl ?? fetch;
	const [terms, setTerms] = useState<Term[] | null>(null);
	const [courses, setCourses] = useState<Course[]>([]);
	const [assessments, setAssessments] = useState<Assessment[]>([]);
	const [selectedTermId, setSelectedTermId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const inFlight = useRef(false);
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const refresh = useCallback(async () => {
		if (inFlight.current) return;
		inFlight.current = true;
		try {
			const [termBody, courseBody, assessmentBody] = await Promise.all([
				readJson<Term[]>(request, TERMS_URL),
				readJson<Course[]>(request, COURSES_URL),
				readJson<Assessment[]>(request, ASSESSMENTS_URL),
			]);
			if (termBody === null || courseBody === null) throw new Error("academic");
			setTerms(termBody);
			setCourses(courseBody);
			setAssessments(assessmentBody ?? []);
			setSelectedTermId((previous) =>
				previous !== null && termBody.some((term) => term.id === previous)
					? previous
					: (termBody[0]?.id ?? null),
			);
			setError(null);
		} catch {
			// Keep the last snapshot; first load says so instead of pretending
			// an empty term is the truth.
			setTerms((previous) => previous ?? []);
			setError("Could not load your courses yet.");
		} finally {
			inFlight.current = false;
		}
	}, [request]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	useServerEvent("waffle-changed", () => {
		if (debounceRef.current !== null) clearTimeout(debounceRef.current);
		debounceRef.current = setTimeout(() => {
			debounceRef.current = null;
			void refresh();
		}, 250);
	});
	useServerResync(() => void refresh());
	useEffect(
		() => () => {
			if (debounceRef.current !== null) clearTimeout(debounceRef.current);
		},
		[],
	);

	const addCourse = useCallback(
		async (input: NewCourseInput) => {
			setError(null);
			try {
				const response = await request(COURSES_URL, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"Idempotency-Key": newOutboxKey(),
					},
					body: JSON.stringify({ ...input, color: null }),
				});
				if (!response.ok) {
					setError("Could not add the course.");
					return;
				}
				await refresh();
			} catch {
				setError("Could not add the course.");
			}
		},
		[request, refresh],
	);

	return (
		<div className="flex h-full min-h-0 flex-col">
			<TopBar>
				<h1 className="truncate font-title text-3xl tracking-tight">Academic</h1>
			</TopBar>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto w-full max-w-3xl px-4 pb-10 pt-4 md:px-6">
					{error !== null ? (
						<p className="mb-2 px-2 text-xs text-muted-foreground/60">{error}</p>
					) : null}
					{terms === null ? (
						<p className="px-2 py-6 text-xs text-muted-foreground/60">Loading…</p>
					) : (
						<CourseList
							terms={terms}
							courses={courses}
							assessments={assessments}
							selectedTermId={selectedTermId}
							now={now}
							onSelectTerm={setSelectedTermId}
							onAddCourse={addCourse}
						/>
					)}
				</div>
			</div>
		</div>
	);
}
