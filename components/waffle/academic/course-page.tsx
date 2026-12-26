"use client";

/**
 * THE COURSE PAGE (segment 14, tasks 14.1–14.2; design §8.6, §12.3).
 *
 * The header is THE shared TopBar (never a bespoke bar): the course code and
 * title in the serif voice, with the instructor, term and credits in one
 * mono meta line beneath it. Then the five tabs — Assignments · Readings ·
 * Schedule · Lectures · Grade — and the one panel that is open.
 *
 * `CoursePage` is presentational: the panels are nodes supplied by the
 * caller, and every panel that is not supplied is one quiet line. The
 * connected `CourseSurface` supplies the real ones — the assessments table,
 * the timetable, the grade card, and the two plain lists — from ONE read
 * of the course, its term, the grade payload (the computed grade plus the
 * rows it was made of), readings, lectures and class blocks.
 *
 * Writes: a score/status edit is one PATCH; completing the linked task is
 * one POST; both end in a refetch, and `waffle-changed` refetches anyway
 * (notify-then-fetch). The grade arithmetic is `computeGrade` and
 * `neededOnRemaining` from the core; this file only formats.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { newOutboxKey } from "@/lib/outbox";
import { TopBar } from "@/components/top-bar";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { TaskDrawer } from "@/components/waffle/task-drawer";
import { cn } from "@/lib/utils";
import {
	VIEW_TIME_ZONE,
	humanDayLabel,
	localDayKey,
	neededOnRemaining,
	type Assessment,
	type ClassBlock,
	type Course,
	type GradeResult,
	type Lecture,
	type MaterialLanguage,
	type Reading,
	type Term,
	type ViewTask,
} from "@/src/core";
import { AssessmentsTable, type AssessmentEdit } from "./assessments-table.tsx";
import { DEFAULT_GRADE_TARGET_PCT, GradeCard } from "./grade-card.tsx";
import { CourseLanguageSelect, MaterialsTab, setCourseLanguage } from "./materials-tab.tsx";
import { StudyPlanPanel } from "./study-plan-panel.tsx";
import { Timetable } from "./timetable.tsx";

export type AcademicTabId =
	| "assignments"
	| "readings"
	| "schedule"
	| "lectures"
	| "grade"
	| "materials";

/** Design §8.6 order, exactly. */
export const ACADEMIC_TABS: readonly { id: AcademicTabId; label: string }[] = [
	{ id: "assignments", label: "Assignments" },
	{ id: "readings", label: "Readings" },
	{ id: "schedule", label: "Schedule" },
	{ id: "lectures", label: "Lectures" },
	{ id: "grade", label: "Grade" },
	// Segment 23 (addendum L5): the course's book/slides shelf. Appended
	// AFTER the design §8.6 five, so the frozen order is untouched.
	{ id: "materials", label: "Materials" },
];

/** One quiet line per empty panel (design: blank states are one line). */
const EMPTY_PANEL: Record<AcademicTabId, string> = {
	assignments: "No assessments yet.",
	readings: "No readings yet.",
	schedule: "No classes on the timetable yet.",
	lectures: "No lectures yet.",
	grade: "No graded work yet.",
	materials: "No material yet.",
};

export interface CoursePageProps {
	course: Course;
	term: Term | null;
	/** The tab the page opens on (tests / deep links); Assignments by default. */
	initialTab?: AcademicTabId;
	/** The five panels; an absent panel renders its quiet empty line. */
	assignments?: ReactNode;
	readings?: ReactNode;
	schedule?: ReactNode;
	lectures?: ReactNode;
	grade?: ReactNode;
	materials?: ReactNode;
	/** When supplied, the header shows the course-language selector
	 *  (segment 23, task 23.5); a new material inherits the value. */
	onLanguageChange?: (language: MaterialLanguage | null) => void;
	/** "Start a session in this language" (segment 24, addendum L7): shown
	 *  only when the course HAS a language — the action creates a chat with
	 *  it stamped, so the teacher and quizzes use it from turn 1. */
	onStartSession?: () => void;
}

export function CoursePage({
	course,
	term,
	initialTab = "assignments",
	assignments,
	readings,
	schedule,
	lectures,
	grade,
	materials,
	onLanguageChange,
	onStartSession,
}: CoursePageProps) {
	const [tab, setTab] = useState<AcademicTabId>(initialTab);
	const panels: Record<AcademicTabId, ReactNode> = {
		assignments,
		readings,
		schedule,
		lectures,
		grade,
		materials,
	};
	const active = panels[tab];

	return (
		<div data-testid="course-page" className="flex h-full min-h-0 flex-col">
			<TopBar>
				<h1
					data-testid="course-title"
					className="min-w-0 truncate font-title text-3xl tracking-tight"
				>
					{course.code} — {course.title}
				</h1>
				{onStartSession === undefined || !course.language ? null : (
					<button
						type="button"
						data-testid="start-course-session"
						onClick={onStartSession}
						className="ml-auto shrink-0 rounded-sm border border-border/60 bg-transparent px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground transition-colors hover:border-border hover:text-foreground"
					>
						Start a session in this language
					</button>
				)}
				{onLanguageChange === undefined ? null : (
					<CourseLanguageSelect course={course} onChange={onLanguageChange} />
				)}
			</TopBar>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto w-full max-w-4xl px-4 pb-10 pt-4 md:px-6">
					<p
						data-testid="course-meta"
						className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground"
					>
						{[
							course.instructor ?? "No instructor",
							term?.name ?? "No term",
							course.credits === null ? null : `${course.credits} cr`,
						]
							.filter((part): part is string => part !== null)
							.join(" · ")}
					</p>

					<nav
						role="tablist"
						aria-label="Course sections"
						className="mt-4 flex gap-1 overflow-x-auto border-b border-border/60"
					>
						{ACADEMIC_TABS.map((entry) => (
							<button
								key={entry.id}
								type="button"
								role="tab"
								id={`tab-${entry.id}`}
								data-testid={`tab-${entry.id}`}
								aria-selected={tab === entry.id}
								aria-controls={`panel-${entry.id}`}
								onClick={() => setTab(entry.id)}
								className={cn(
									"-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-xs uppercase tracking-widest transition-colors",
									tab === entry.id
										? "border-foreground text-foreground"
										: "border-transparent text-muted-foreground hover:text-foreground",
								)}
							>
								{entry.label}
							</button>
						))}
					</nav>

					<section
						role="tabpanel"
						id={`panel-${tab}`}
						data-testid={`panel-${tab}`}
						aria-labelledby={`tab-${tab}`}
						className="pt-4"
					>
						{active ?? (
							<p className="px-2 py-6 text-xs text-muted-foreground/60">{EMPTY_PANEL[tab]}</p>
						)}
					</section>
				</div>
			</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Readings and lectures — plain rows; the record is never a second editor
// ---------------------------------------------------------------------------

function dueText(dueAt: string | null, now: Date, timeZone: string): string {
	if (dueAt === null) return "No date";
	return humanDayLabel(localDayKey(dueAt, timeZone), localDayKey(now, timeZone));
}

export interface ReadingsPanelProps {
	readings: readonly Reading[];
	now?: Date;
	timeZone?: string;
}

export function ReadingsPanel({
	readings,
	now = new Date(),
	timeZone = VIEW_TIME_ZONE,
}: ReadingsPanelProps) {
	if (readings.length === 0) {
		return <p className="px-2 py-6 text-xs text-muted-foreground/60">No readings yet.</p>;
	}
	return (
		<ul data-testid="readings-panel" className="flex flex-col">
			{readings.map((reading) => (
				<li
					key={reading.id}
					data-testid="reading-row"
					className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border/40 py-2"
				>
					<span className="font-prose text-sm text-foreground">{reading.title}</span>
					{reading.source === null ? null : (
						<span className="font-mono text-[11px] text-muted-foreground">{reading.source}</span>
					)}
					{reading.pages === null ? null : (
						<span className="font-mono text-[11px] text-muted-foreground/60">pp. {reading.pages}</span>
					)}
					<span className="ml-auto font-mono text-[11px] text-muted-foreground">
						{dueText(reading.dueAt, now, timeZone)}
					</span>
					<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground/60">
						{reading.status}
					</span>
				</li>
			))}
		</ul>
	);
}

export interface LecturesPanelProps {
	lectures: readonly Lecture[];
	now?: Date;
	timeZone?: string;
}

export function LecturesPanel({
	lectures,
	now = new Date(),
	timeZone = VIEW_TIME_ZONE,
}: LecturesPanelProps) {
	if (lectures.length === 0) {
		return <p className="px-2 py-6 text-xs text-muted-foreground/60">No lectures yet.</p>;
	}
	const todayKey = localDayKey(now, timeZone);
	const byDate = [...lectures].sort((a, b) => a.onDate.localeCompare(b.onDate) || a.id.localeCompare(b.id));
	return (
		<ul data-testid="lectures-panel" className="flex flex-col">
			{byDate.map((lecture) => (
				<li
					key={lecture.id}
					data-testid="lecture-row"
					className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border/40 py-2"
				>
					<span className="font-mono text-[11px] text-muted-foreground">
						{humanDayLabel(lecture.onDate, todayKey)}
					</span>
					<span className="font-prose text-sm text-foreground">
						{lecture.topic ?? "Lecture"}
					</span>
				</li>
			))}
		</ul>
	);
}

// ---------------------------------------------------------------------------
// The connected surface
// ---------------------------------------------------------------------------

interface CourseGradePayload {
	courseId: string;
	grade: GradeResult;
	assessments: Assessment[];
}

async function readJson<T>(request: typeof fetch, url: string): Promise<T | null> {
	try {
		const response = await request(url, { cache: "no-store" });
		if (!response.ok) return null;
		return (await response.json()) as T;
	} catch {
		return null;
	}
}

/**
 * "Start a session in this language" (segment 24, addendum L7): create a
 * real chat with the course's language stamped at birth (the draft route's
 * optional `language`; the server validates it), and return the chat URL.
 * Null on failure — the caller stays put rather than navigating to a dead
 * session. Pure seam, injected fetch, pinned in the tests.
 */
export async function startCourseSession(
	course: Pick<Course, "code" | "title" | "language">,
	request: typeof fetch,
): Promise<string | null> {
	try {
		const response = await request("/api/chats", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: `${course.code} — ${course.title}`,
				...(course.language ? { language: course.language } : {}),
			}),
		});
		if (!response.ok) return null;
		const body = (await response.json().catch(() => null)) as { id?: unknown } | null;
		return typeof body?.id === "string" ? `/chat/${encodeURIComponent(body.id)}` : null;
	} catch {
		return null;
	}
}

export interface CourseSurfaceProps {
	courseId: string;
	/** Test seam; production uses the global fetch. */
	fetchImpl?: typeof fetch;
	/** Test seam for the race-aware labels (due dates, today's column). */
	now?: Date;
}

/**
 * The connected course surface, mounted by `/academic/[courseId]`. One read
 * loads everything the five tabs show; a score/status edit or the linked
 * task's completion writes once, then refetches — and `waffle-changed`
 * refetches on its own, so a completion made anywhere flips the table
 * without a reload.
 */
export function CourseSurface({
	courseId,
	fetchImpl,
	now = new Date(),
}: CourseSurfaceProps) {
	const request = fetchImpl ?? fetch;
	const [course, setCourse] = useState<Course | null>(null);
	const [term, setTerm] = useState<Term | null>(null);
	const [grade, setGrade] = useState<GradeResult | null>(null);
	const [assessments, setAssessments] = useState<Assessment[]>([]);
	const [readings, setReadings] = useState<Reading[]>([]);
	const [lectures, setLectures] = useState<Lecture[]>([]);
	const [blocks, setBlocks] = useState<ClassBlock[]>([]);
	const [selectedTask, setSelectedTask] = useState<ViewTask | null>(null);
	const [missing, setMissing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const loaded = useRef(false);
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const courseUrl = `/api/waffle/academic/courses/${encodeURIComponent(courseId)}`;
	const query = `?courseId=${encodeURIComponent(courseId)}`;

	const refresh = useCallback(async () => {
		try {
			const response = await request(courseUrl, { cache: "no-store" });
			if (response.status === 404) {
				setMissing(true);
				return;
			}
			if (!response.ok) throw new Error("course");
			const body = (await response.json()) as Course;
			const [termBody, gradeBody, readingBody, lectureBody, blockBody] = await Promise.all([
				readJson<Term[]>(request, "/api/waffle/academic/terms"),
				readJson<CourseGradePayload>(
					request,
					`/api/waffle/academic/grade/${encodeURIComponent(courseId)}`,
				),
				readJson<Reading[]>(request, `/api/waffle/academic/readings${query}`),
				readJson<Lecture[]>(request, `/api/waffle/academic/lectures${query}`),
				readJson<ClassBlock[]>(request, `/api/waffle/academic/blocks${query}`),
			]);
			setCourse(body);
			setTerm((termBody ?? []).find((entry) => entry.id === body.termId) ?? null);
			setGrade(gradeBody?.grade ?? null);
			setAssessments(gradeBody?.assessments ?? []);
			setReadings(readingBody ?? []);
			setLectures(lectureBody ?? []);
			setBlocks(blockBody ?? []);
			setMissing(false);
			setError(null);
			loaded.current = true;
		} catch {
			if (!loaded.current) setError("Could not load the course yet.");
		}
	}, [request, courseUrl, query]);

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

	const changeLanguage = useCallback(
		async (language: MaterialLanguage | null) => {
			const updated = await setCourseLanguage(request, courseId, language);
			if (updated !== null) setCourse(updated);
		},
		[request, courseId],
	);

	const startSession = useCallback(async () => {
		if (course === null) return;
		const target = await startCourseSession(course, request);
		// The session is created server-side; a full navigation is the
		// honest move here (the chat page owns its own loader and stream).
		if (target !== null) window.location.assign(target);
	}, [course, request]);

	const editAssessment = useCallback(
		async (id: string, patch: AssessmentEdit) => {
			try {
				const response = await request(
					`/api/waffle/academic/assessments/${encodeURIComponent(id)}`,
					{
						method: "PATCH",
						headers: {
							"content-type": "application/json",
							"Idempotency-Key": newOutboxKey(),
						},
						body: JSON.stringify(patch),
					},
				);
				if (!response.ok) return;
				await refresh();
			} catch {
				/* offline: the next waffle-changed refetch is the truth */
			}
		},
		[request, refresh],
	);

	const loadTask = useCallback(
		async (taskId: string) => {
			const body = await readJson<ViewTask>(
				request,
				`/api/waffle/tasks/${encodeURIComponent(taskId)}`,
			);
			if (body !== null) setSelectedTask(body);
		},
		[request],
	);

	const setTaskCompleted = useCallback(
		async (taskId: string, completed: boolean) => {
			try {
				await request(`/api/waffle/tasks/${encodeURIComponent(taskId)}/complete`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"Idempotency-Key": newOutboxKey(),
					},
					body: JSON.stringify({ completed }),
				});
			} catch {
				/* offline: the refetch is truth */
			}
			await refresh();
			await loadTask(taskId);
		},
		[request, refresh, loadTask],
	);

	if (missing) {
		return (
			<div className="flex h-full min-h-0 flex-col">
				<TopBar>
					<h1 className="truncate font-title text-3xl tracking-tight">Course</h1>
				</TopBar>
				<p className="px-6 py-6 text-xs text-muted-foreground/60">Course not found.</p>
			</div>
		);
	}

	if (course === null) {
		return (
			<div className="flex h-full min-h-0 flex-col">
				<TopBar>
					<h1 className="truncate font-title text-3xl tracking-tight">Academic</h1>
				</TopBar>
				<p className="px-6 py-6 text-xs text-muted-foreground/60">{error ?? "Loading…"}</p>
			</div>
		);
	}

	const targetPct = DEFAULT_GRADE_TARGET_PCT;
	const neededPct = neededOnRemaining(assessments, targetPct);

	return (
		<>
			<CoursePage
				course={course}
				term={term}
				assignments={
					assessments.length === 0 ? undefined : (
						<AssessmentsTable
							assessments={assessments}
							now={now}
							onEdit={(id, patch) => void editAssessment(id, patch)}
							onOpenTask={(taskId) => void loadTask(taskId)}
							onCompleteTask={(taskId) => void setTaskCompleted(taskId, true)}
						/>
					)
				}
				readings={
					readings.length === 0 ? undefined : <ReadingsPanel readings={readings} now={now} />
				}
				schedule={
					blocks.length === 0 ? undefined : (
						<Timetable blocks={blocks} courses={[course]} now={now} />
					)
				}
				lectures={
					lectures.length === 0 ? undefined : (
						<LecturesPanel lectures={lectures} now={now} />
					)
				}
				grade={
					assessments.length === 0 || grade === null ? undefined : (
						<GradeCard grade={grade} targetPct={targetPct} neededPct={neededPct} />
					)
				}
				materials={
					<MaterialsTab
						courseId={courseId}
						course={course}
						fetchImpl={fetchImpl}
						studyPlan={<StudyPlanPanel courseId={courseId} fetchImpl={fetchImpl} />}
					/>
				}
				onLanguageChange={(language) => void changeLanguage(language)}
				onStartSession={() => void startSession()}
			/>
			<TaskDrawer
				task={selectedTask}
				onClose={() => setSelectedTask(null)}
				onComplete={(completed) => {
					if (selectedTask !== null) void setTaskCompleted(selectedTask.id, completed);
				}}
			/>
		</>
	);
}
