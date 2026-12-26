"use client";

/**
 * TODAY (segment 10, design §8.3, §12.1) — the landing page and the daily
 * driver. It renders, in order: NOW, NEXT, CAPTURED (the last three entries,
 * faded), then the RESURFACED slot segment 16 fills. No red counts, no "you
 * have 40 tasks", no streak: the number is there, the tone is not.
 *
 * `TodayView` is presentational (the render pins drive it with a fixed clock
 * and fixture rows); `TodaySurface` is the connected instance `/` mounts:
 * one fetch of tasks + the three most recent captures + the project/label
 * vocabularies, then `waffle-changed` (notify-then-fetch, 250 ms trailing
 * debounce) and reconnect resync.
 *
 * NOW is the view model's decision (overdue + due today, sorted by
 * (priority, due time), capped at 7). "Show all" reveals the tail the model
 * handed back. An overdue row's Reschedule is the row's own native
 * `<details>` menu — tomorrow / next evening / pick a day — and writes ONE
 * bulk call, never one request per keystroke.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EntryDrawer } from "@/components/waffle/entry-drawer";
import { EmptySurface } from "@/components/waffle/empty-surface";
import { TaskDrawer, uploadTaskMedia } from "@/components/waffle/task-drawer";
import { adoptMedia, mediaListUrl, type MediaListBody } from "@/components/waffle/media-strip";
import { CommandPaletteHost } from "@/components/waffle/command-palette";
import { InsightsCardHost, ResurfacedCard } from "@/components/waffle/insights-card";
import { TaskList, bulkReschedule } from "@/components/waffle/task-list";
import { moveTaskOnBoard } from "@/components/waffle/board-view";
import { duplicatePayload } from "@/components/waffle/task-copy";
import { sendWrite, type WriteResult } from "@/components/waffle/write";
import { requestQuickAdd } from "@/components/waffle/quick-add";
import { useServerEvent, useServerResync } from "@/components/server-events";
import {
	VIEW_TIME_ZONE,
	buildToday,
	reschedulePatch,
	type Entry,
	type EntryMedia,
	type Label,
	type Project,
	type RescheduleChoice,
	type Section,
	type TaskRow,
	type TodayModel,
	type ViewTask,
} from "@/src/core";

/** The captured rows are faded to the log's remember-me register. */
const CAPTURED_FADE = "opacity-60";

/** The keyboard delete's undo window (design: ⌫ deletes with undo). */
export const DELETE_UNDO_MS = 10_000;

/** "Sun 1 Nov" — today's marker (the one gold text the design allows). */
export function todayMarker(now: Date, timeZone = VIEW_TIME_ZONE): string {
	return new Intl.DateTimeFormat("en-GB", {
		timeZone,
		weekday: "short",
		day: "numeric",
		month: "short",
	}).format(now);
}

function SectionHeading({ children }: { children: ReactNode }) {
	return (
		<h2 className="mb-1 px-2 text-xs uppercase tracking-widest text-muted-foreground/70">
			{children}
		</h2>
	);
}

export interface TodayViewProps {
	model: TodayModel;
	/** The last three captures, newest first (design §8.3 CAPTURED). */
	captured?: readonly Entry[];
	/** The test seam for CAPTURED's clock (entries carry their own stamp). */
	now?: Date;
	/** Segment 16's RESURFACED card; the heading and order are fixed here. */
	resurfaced?: ReactNode;
	/** Segment 16's "This week" card, rendered at the top of the task content.
	 *  Absent until the connected surface supplies it. */
	insights?: ReactNode;
	/** Test/parent seam: start with the NOW tail expanded. */
	initialShowAll?: boolean;
	/** The keyboard's current row (E / Space / ⌫ act on it). */
	activeId?: string | null;
	onOpenTask?: (row: TaskRow) => void;
	onCompleteTask?: (row: TaskRow) => void;
	onReschedule?: (row: TaskRow, choice: RescheduleChoice) => void;
	onOpenEntry?: (entry: Entry) => void;
	onCapture?: () => void;
}

export function TodayView({
	model,
	captured = [],
	now,
	resurfaced,
	insights,
	initialShowAll = false,
	activeId = null,
	onOpenTask,
	onCompleteTask,
	onReschedule,
	onOpenEntry,
	onCapture,
}: TodayViewProps) {
	const [showAll, setShowAll] = useState(initialShowAll);
	const nowRows = showAll ? [...model.now, ...model.nowMore] : model.now;
	const captures = captured.slice(0, 3);
	const marker = todayMarker(now ?? new Date());

	return (
		<div data-testid="today" className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pb-10 pt-6 sm:px-6">
			<header className="flex items-baseline justify-between px-2">
				<h1 className="font-title text-2xl tracking-tight">Today</h1>
				<span data-testid="today-marker" className="font-mono text-xs text-lh-gold">
					{marker}
				</span>
			</header>

			{insights === undefined ? null : (
				<div data-testid="today-insights">{insights}</div>
			)}

			<section data-testid="today-now">
				<SectionHeading>Now</SectionHeading>
				<TaskList
					rows={nowRows}
					activeId={activeId}
					empty="Nothing due today."
					onOpen={onOpenTask}
					onComplete={onCompleteTask}
					onReschedule={onReschedule}
				/>
				{!showAll && model.nowMore.length > 0 ? (
					<button
						type="button"
						data-testid="today-show-all"
						onClick={() => setShowAll(true)}
						className="mt-1 px-2 text-xs text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11"
					>
						Show all ({model.now.length + model.nowMore.length})
					</button>
				) : null}
			</section>

			<section data-testid="today-next">
				<SectionHeading>Next</SectionHeading>
				<TaskList
					groups={model.next}
					empty="The week is clear."
					activeId={activeId}
					onOpen={onOpenTask}
					onComplete={onCompleteTask}
					onReschedule={onReschedule}
				/>
			</section>

			<section data-testid="today-captured">
				<SectionHeading>Captured</SectionHeading>
				{captures.length === 0 ? (
					<p className="px-2 py-2 text-xs text-muted-foreground/60">Nothing captured yet.</p>
				) : (
					<ul className="flex flex-col">
						{captures.map((entry) => (
							<li key={entry.id}>
								<button
									type="button"
									data-testid="today-captured-row"
									data-entry-id={entry.id}
									onClick={() => onOpenEntry?.(entry)}
									className={`flex w-full items-baseline gap-2 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-accent/60 pointer-coarse:py-2.5 ${CAPTURED_FADE}`}
								>
									<span className="w-[44px] shrink-0 font-mono text-xs tabular-nums text-muted-foreground/70">
										{new Intl.DateTimeFormat("en-GB", {
											timeZone: VIEW_TIME_ZONE,
											hour: "2-digit",
											minute: "2-digit",
											hourCycle: "h23",
										}).format(new Date(entry.createdAt))}
									</span>
									<span className="truncate font-prose text-sm text-muted-foreground">
										{entry.title}
									</span>
								</button>
							</li>
						))}
					</ul>
				)}
				{onCapture !== undefined ? (
					<button
						type="button"
						data-testid="today-capture"
						onClick={onCapture}
						className="mt-1 px-2 text-xs text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11"
					>
						Capture something
					</button>
				) : null}
			</section>

			{/* Segment 16's card. The slot exists now so the heading and the
			    order never move when it lands. */}
			<section data-testid="today-resurfaced">
				<SectionHeading>Resurfaced</SectionHeading>
				{resurfaced ?? (
					<p className="px-2 py-2 text-xs text-muted-foreground/60">Nothing resurfaced.</p>
				)}
			</section>
		</div>
	);
}

// ---------------------------------------------------------------------------
// The connected surface
// ---------------------------------------------------------------------------

const TASKS_URL = "/api/waffle/tasks?limit=200&includeArchived=0";
const ENTRIES_URL = "/api/waffle/entries?limit=3&includeArchived=0";
const PROJECTS_URL = "/api/waffle/projects?includeArchived=0";
const LABELS_URL = "/api/waffle/labels";

async function readJson<T>(url: string): Promise<T | null> {
	try {
		const response = await fetch(url, { cache: "no-store" });
		if (!response.ok) return null;
		return (await response.json()) as T;
	} catch {
		return null;
	}
}

/** POST one task write with its own idempotency key (design's write law).
 *  The result is RETURNED — a refusal must reach the drawer, never an empty
 *  catch (the old shape turned a missing `crypto.randomUUID` on plain HTTP
 *  into buttons that silently did nothing). */
export async function sendTaskWrite(
	path: string,
	body: unknown,
	method: "POST" | "PATCH" = "POST",
): Promise<WriteResult> {
	return sendWrite(path, { method, body });
}

/** The reschedule write the view's menu performs: ONE bulk call (10.3's
 *  route contract), never a request per row event. */
export async function rescheduleTask(
	row: TaskRow,
	choice: RescheduleChoice,
	now: Date = new Date(),
	timeZone = VIEW_TIME_ZONE,
): Promise<boolean> {
	const patch = reschedulePatch(row.task, choice, now, timeZone);
	if (patch === null) return false;
	const response = await sendTaskWrite("/api/waffle/tasks/bulk", {
		ids: [row.task.id],
		patch,
	});
	return response.ok;
}

/** The complete / un-complete write (the drawer's toggle and Space). */
export async function completeTask(
	taskId: string,
	completed = true,
): Promise<boolean> {
	const response = await sendTaskWrite(
		`/api/waffle/tasks/${encodeURIComponent(taskId)}/complete`,
		{ completed },
	);
	return response.ok;
}

const SECTIONS_URL = "/api/waffle/sections";

export function TodaySurface() {
	const [tasks, setTasks] = useState<ViewTask[] | null>(null);
	const [captured, setCaptured] = useState<Entry[]>([]);
	const [projects, setProjects] = useState<Project[]>([]);
	const [labels, setLabels] = useState<Label[]>([]);
	const [sections, setSections] = useState<Section[]>([]);
	const [selectedEntry, setSelectedEntry] = useState<Entry | null>(null);
	const [selectedTask, setSelectedTask] = useState<ViewTask | null>(null);
	const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
	const [deleted, setDeleted] = useState<ViewTask | null>(null);
	const deleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [media, setMedia] = useState<EntryMedia[]>([]);
	const [ml, setMl] = useState({ ocr: false, transcript: false });
	const [error, setError] = useState<string | null>(null);
	const [writeError, setWriteError] = useState<string | null>(null);
	const inFlight = useRef(false);
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const refresh = useCallback(async () => {
		if (inFlight.current) return;
		inFlight.current = true;
		try {
			const [taskBody, entryBody, projectBody, labelBody, sectionBody] = await Promise.all([
				readJson<{ tasks?: ViewTask[] }>(TASKS_URL),
				readJson<{ entries?: Entry[] }>(ENTRIES_URL),
				readJson<Project[]>(PROJECTS_URL),
				readJson<Label[]>(LABELS_URL),
				readJson<Section[]>(SECTIONS_URL),
			]);
			if (taskBody === null) throw new Error("tasks");
			const nextTasks = taskBody.tasks ?? [];
			setTasks(nextTasks);
			setCaptured((entryBody?.entries ?? []).slice(0, 3));
			setProjects(projectBody ?? []);
			setLabels(labelBody ?? []);
			setSections(sectionBody ?? []);
			// Keep the open drawer pointed at the store's fresh row (same id,
			// same draft — the drawer resets on identity, not on refetch).
			setSelectedTask((previous) =>
				previous === null ? null : (nextTasks.find((task) => task.id === previous.id) ?? null),
			);
			setError(null);
		} catch {
			// A transient failure keeps the last snapshot; first load says so
			// instead of pretending an empty day is the truth.
			setTasks((previous) => previous ?? []);
			setError("Could not load your day yet.");
		} finally {
			inFlight.current = false;
		}
	}, []);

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

	const loadMedia = useCallback(async (taskId: string) => {
		adoptMedia(await readJson<MediaListBody>(mediaListUrl("task", taskId)), setMedia, setMl);
	}, []);

	useEffect(() => {
		if (selectedTask === null) {
			setMedia([]);
			return;
		}
		void loadMedia(selectedTask.id);
	}, [selectedTask?.id, loadMedia]);

	// The model is rebuilt on every fetch, not on every render: the clock is
	// a value, not a ticker (a row must not jump while the user reads it).
	const clock = useMemo(() => new Date(), [tasks]);
	const model = useMemo(
		() => (tasks === null ? null : buildToday(tasks, { now: clock, projects, labels })),
		[tasks, clock, projects, labels],
	);

	// The keyboard's row: the explicitly active one, else the first NOW row
	// (so Space/E/⌫ work on a fresh page without a pointer).
	const activeTask = useMemo(() => {
		const all = tasks ?? [];
		const explicit = activeTaskId === null ? null : (all.find((task) => task.id === activeTaskId) ?? null);
		if (explicit !== null) return explicit;
		return model?.now[0]?.task ?? model?.next[0]?.tasks[0]?.task ?? null;
	}, [tasks, activeTaskId, model]);

	const deleteWithUndo = useCallback(
		(task: ViewTask) => {
			if (deleteTimer.current !== null) clearTimeout(deleteTimer.current);
			setDeleted(task);
			setTasks((previous) => (previous === null ? previous : previous.filter((row) => row.id !== task.id)));
			setActiveTaskId((current) => (current === task.id ? null : current));
			deleteTimer.current = setTimeout(() => {
				deleteTimer.current = null;
				setDeleted(null);
				void fetch(`/api/waffle/tasks/${encodeURIComponent(task.id)}?soft=0`, {
					method: "DELETE",
				}).finally(() => void refresh());
			}, DELETE_UNDO_MS);
		},
		[refresh],
	);

	const undoDelete = useCallback(() => {
		if (deleteTimer.current !== null) {
			clearTimeout(deleteTimer.current);
			deleteTimer.current = null;
		}
		setDeleted(null);
		void refresh();
	}, [refresh]);

	useEffect(
		() => () => {
			if (deleteTimer.current !== null) clearTimeout(deleteTimer.current);
		},
		[],
	);

	// The registry's task keys land here (segment 10.4): E opens the drawer,
	// Space completes, ⌫ deletes with the 10 s undo window.
	useEffect(() => {
		const listeners: [string, () => void][] = [
			[
				"lh:kbd-edit-task",
				() => {
					if (activeTask !== null) setSelectedTask(activeTask);
				},
			],
			[
				"lh:kbd-complete-task",
				() => {
					if (activeTask !== null) void completeTask(activeTask.id).then(() => refresh());
				},
			],
			[
				"lh:kbd-delete-task",
				() => {
					if (activeTask !== null) deleteWithUndo(activeTask);
				},
			],
		];
		for (const [name, listener] of listeners) window.addEventListener(name, listener);
		return () => {
			for (const [name, listener] of listeners) window.removeEventListener(name, listener);
		};
	}, [activeTask, deleteWithUndo, refresh]);

	const onCompleteTask = useCallback(
		(row: TaskRow) => {
			void completeTask(row.task.id).then(() => refresh());
		},
		[refresh],
	);

	const onReschedule = useCallback(
		(row: TaskRow, choice: RescheduleChoice) => {
			void rescheduleTask(row, choice).then(() => refresh());
		},
		[refresh],
	);

	// ── the drawer's writes (save once on blur/close, then one PATCH) ──────
	// Every failure becomes a line in the drawer; nothing is swallowed.
	const report = useCallback((result: WriteResult) => {
		setWriteError(result.ok ? null : result.message);
	}, []);

	const onSaveTask = useCallback(
		async (patch: object) => {
			if (selectedTask === null) return;
			const result = await sendTaskWrite(
				`/api/waffle/tasks/${encodeURIComponent(selectedTask.id)}`,
				patch,
				"PATCH",
			);
			report(result);
			await refresh();
		},
		[selectedTask, refresh, report],
	);

	const onDrawerComplete = useCallback(
		async (completed: boolean) => {
			if (selectedTask === null) return;
			const result = await sendTaskWrite(
				`/api/waffle/tasks/${encodeURIComponent(selectedTask.id)}/complete`,
				{ completed },
			);
			report(result);
			await refresh();
		},
		[selectedTask, refresh, report],
	);

	const onDeleteTask = useCallback(async () => {
		if (selectedTask === null) return;
		const id = selectedTask.id;
		setSelectedTask(null);
		const result = await sendWrite(`/api/waffle/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
		report(result);
		await refresh();
	}, [selectedTask, refresh, report]);

	const onDuplicateTask = useCallback(async () => {
		if (selectedTask === null) return;
		const result = await sendTaskWrite("/api/waffle/tasks", duplicatePayload(selectedTask));
		report(result);
		await refresh();
	}, [selectedTask, refresh, report]);

	const onAddSubtask = useCallback(
		async (input: { parentId: string; title: string }) => {
			const result = await sendTaskWrite("/api/waffle/tasks", input);
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const onRemoveSubtask = useCallback(
		async (id: string) => {
			const result = await sendWrite(`/api/waffle/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const onToggleSubtask = useCallback(
		async (id: string, completed: boolean) => {
			const result = await sendWrite(`/api/waffle/tasks/${encodeURIComponent(id)}/complete`, {
				body: { completed },
			});
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const onAddReminder = useCallback(
		async (body: object) => {
			const result = await sendTaskWrite("/api/waffle/reminders", body);
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const onRemoveReminder = useCallback(
		async (id: string) => {
			const result = await sendWrite(`/api/waffle/reminders/${encodeURIComponent(id)}`, { method: "DELETE" });
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const onUploadMedia = useCallback(
		async (file: File) => {
			if (selectedTask === null) return;
			try {
				await uploadTaskMedia(selectedTask.id, file);
				setWriteError(null);
			} catch {
				setWriteError("The photo could not be attached.");
			}
			await loadMedia(selectedTask.id);
		},
		[selectedTask, loadMedia],
	);

	const onRemoveMedia = useCallback(
		async (id: string) => {
			if (selectedTask === null) return;
			setMedia((current) => current.filter((row) => row.id !== id));
			const result = await sendWrite(`/api/waffle/media/${encodeURIComponent(id)}`, { method: "DELETE" });
			report(result);
			await loadMedia(selectedTask.id);
		},
		[selectedTask, loadMedia, report],
	);

	if (model === null) {
		return (
			<div className="mx-auto w-full max-w-3xl px-6 pb-10 pt-6">
				<p className="px-2 py-6 text-xs text-muted-foreground/60">Loading…</p>
			</div>
		);
	}

	const subtasks = selectedTask === null
		? []
		: (tasks ?? []).filter((task) => task.parentId === selectedTask.id);

	return (
		<>
			{error !== null && tasks !== null ? (
				<p className="mx-auto w-full max-w-3xl px-6 text-xs text-muted-foreground/60">{error}</p>
			) : null}
			{model.now.length === 0 && model.next.length === 0 && captured.length === 0 ? (
				// Task 26.5: the empty day keeps the week's numbers. The card is
				// the same one the full view mounts; the empty surface renders it
				// in its compact column.
				<EmptySurface
					testid="today-empty"
					title="Today"
					line="Nothing scheduled yet."
					hint="Press ⌘⇧Space to capture"
					insights={<InsightsCardHost />}
				/>
			) : (
				<TodayView
					model={model}
					captured={captured}
					insights={<InsightsCardHost />}
					resurfaced={<ResurfacedCard onOpen={setSelectedEntry} />}
					onOpenEntry={setSelectedEntry}
					activeId={activeTask?.id ?? null}
					onOpenTask={(row) => {
						setActiveTaskId(row.task.id);
						setSelectedTask(row.task);
					}}
					onCompleteTask={onCompleteTask}
					onReschedule={onReschedule}
					onCapture={requestQuickAdd}
				/>
			)}
			{deleted !== null ? (
				<div
					role="status"
					data-testid="today-deleted"
					className="mx-auto flex w-full max-w-3xl items-center gap-2 px-6 py-1 text-xs"
				>
					<span className="text-muted-foreground">Deleted “{deleted.title}”</span>
					<button
						type="button"
						data-testid="today-deleted-undo"
						onClick={undoDelete}
						className="text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
					>
						Undo
					</button>
				</div>
			) : null}
			<EntryDrawer entry={selectedEntry} onClose={() => setSelectedEntry(null)} />
			<TaskDrawer
				task={selectedTask}
				projects={projects}
				sections={sections}
				labels={labels}
				subtasks={subtasks}
				media={media}
				ocrConfigured={ml.ocr}
				transcribeConfigured={ml.transcript}
				activity={[]}
				onSave={onSaveTask}
				onClose={() => setSelectedTask(null)}
				onComplete={(completed) => void onDrawerComplete(completed)}
				onDelete={() => void onDeleteTask()}
				onDuplicate={() => void onDuplicateTask()}
				onAddSubtask={(input) => void onAddSubtask(input)}
				onRemoveSubtask={(id) => void onRemoveSubtask(id)}
				onToggleSubtask={(id, completed) => void onToggleSubtask(id, completed)}
				onAddReminder={(body) => void onAddReminder(body)}
				onRemoveReminder={(id) => void onRemoveReminder(id)}
				onUploadMedia={(file) => void onUploadMedia(file)}
				onRemoveMedia={(id) => void onRemoveMedia(id)}
				writeError={writeError}
			/>
			<CommandPaletteHost
				task={activeTask === null ? null : { id: activeTask.id, title: activeTask.title }}
				sections={sections}
				onComplete={(id) => void completeTask(id).then(() => refresh())}
				onReschedule={(id, choice) => void bulkReschedule([id], choice).then(() => refresh())}
				onMove={(id, sectionId) => {
					const target = tasks?.find((task) => task.id === id) ?? null;
					void moveTaskOnBoard(id, {
						projectId: target?.projectId ?? null,
						sectionId,
					}).then(() => refresh());
				}}
			/>
		</>
	);
}
