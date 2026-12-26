"use client";

/**
 * THE TASK DRAWER (segment 10, design §8.4, §12.3) — every field of a task,
 * edited in one place and saved ONCE on blur/close, never per keystroke.
 *
 * The field list is §8.4's: title, notes, project/section, labels, priority,
 * due (date + optional time), deadline, duration, reminders, subtasks (one
 * level), attachments, activity, duplicate, delete, and the
 * complete/uncomplete state. "Move to" is the project/section pair — there
 * is no second control that could disagree with it.
 *
 * The draft diff is pure (`taskDraftPatch`): an unchanged drawer returns
 * null and a blur writes nothing. Local day/clock inputs convert through the
 * core view model's one converter, so a drawer never invents a timezone.
 *
 * BIDI (segment 22, L3): the title and notes inputs carry `dir="auto"` (a
 * caret follows what the owner types, so an Arabic task title starts on the
 * right), subtask titles and activity labels get `dir="auto"` + `BidiText`,
 * and each activity stamp is a `<bdi>`. Every control's LABEL ("Due",
 * "Priority", …) is chrome and stays LTR.
 *
 * The ACTIVITY trail has a read since segment 26.4: the drawer fetches
 * `GET /api/waffle/tasks/:id/activity` when it opens (newest first, capped)
 * and renders it read-only. The optional `activity` prop stays as the
 * test/SSR seam and wins when non-empty, so the pure render pin needs no
 * network.
 *
 * One honest gap remains (recorded in the segment Notes): subtask REORDER
 * needs a store method the task engine does not expose (`moveTask` refuses a
 * subtask), so add/remove ship and reorder does not pretend.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { BidiText } from "@/components/waffle/entry-drawer";
import { MediaStrip } from "@/components/waffle/media-strip";
import { prepareImageFile, uploadMediaFile } from "@/components/waffle/capture-dialog";
import { ReminderEditor, type ReminderBody } from "@/components/waffle/reminder-editor";
import { newOutboxKey } from "@/lib/outbox";
import {
	VIEW_TIME_ZONE,
	localDateTimeFields,
	localInstant,
	type EntryMedia,
	type Label,
	type Project,
	type Section,
	type ViewTask,
} from "@/src/core";

// ---------------------------------------------------------------------------
// The draft — pure, testable, and the only thing a save reads
// ---------------------------------------------------------------------------

export interface TaskDraft {
	title: string;
	notes: string;
	projectId: string | null;
	sectionId: string | null;
	labelIds: string[];
	priority: 1 | 2 | 3 | 4;
	/** `YYYY-MM-DD` local, or "" for no due date. */
	dueDay: string;
	/** `HH:mm` local, or "" for an all-day due date. */
	dueClock: string;
	deadlineDay: string;
	deadlineClock: string;
	durationMin: string;
}

/** The writable fields `PATCH /api/waffle/tasks/:id` accepts (design §13). */
export interface TaskDraftPatch {
	title?: string;
	notes?: string;
	projectId?: string | null;
	sectionId?: string | null;
	labelIds?: string[];
	priority?: 1 | 2 | 3 | 4;
	dueAt?: string | null;
	dueHasTime?: boolean;
	dueTimezone?: string | null;
	deadlineAt?: string | null;
	durationMin?: number | null;
}

/** One read-only activity line (the store's `activity` rows). */
export interface TaskActivity {
	at: string;
	kind: string;
	label?: string;
}

/** Human text for a store `activity.kind` — presentation only. */
export function taskActivityLabel(kind: string): string {
	switch (kind) {
		case "task.created":
			return "Created";
		case "task.updated":
			return "Updated";
		case "task.moved":
			return "Moved";
		case "task.bulk":
			return "Changed";
		case "task.completed":
			return "Completed";
		case "task.uncompleted":
			return "Reopened";
		case "task.auto-reminder":
			return "Reminder set";
		default: {
			const suffix = kind.startsWith("task.") ? kind.slice("task.".length) : kind;
			const words = suffix.replace(/[._-]+/gu, " ").trim();
			return words === "" ? kind : `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
		}
	}
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	const left = [...a].sort();
	const right = [...b].sort();
	return left.every((value, index) => value === right[index]);
}

/** The drawer's starting state for a task. Pure. */
export function taskDraftFrom(task: ViewTask, timeZone = VIEW_TIME_ZONE): TaskDraft {
	const due = task.dueAt === null ? null : localDateTimeFields(task.dueAt, timeZone);
	const deadline = task.deadlineAt === null ? null : localDateTimeFields(task.deadlineAt, timeZone);
	return {
		title: task.title,
		notes: task.notes,
		projectId: task.projectId,
		sectionId: task.sectionId,
		labelIds: [...(task.labelIds ?? [])].sort(),
		priority: task.priority,
		dueDay: due?.day ?? "",
		dueClock: task.dueHasTime && due !== null ? due.clock : "",
		deadlineDay: deadline?.day ?? "",
		deadlineClock:
			deadline !== null && deadline.clock !== "00:00" ? deadline.clock : "",
		durationMin: task.durationMin === null ? "" : String(task.durationMin),
	};
}

/** One patch for everything that changed since the drawer opened — null
 *  when nothing did (a blur is not a write). Pure. */
export function taskDraftPatch(
	task: ViewTask,
	draft: TaskDraft,
	timeZone = VIEW_TIME_ZONE,
): TaskDraftPatch | null {
	const original = taskDraftFrom(task, timeZone);
	const patch: TaskDraftPatch = {};

	const title = draft.title.trim();
	if (title !== "" && title !== original.title) patch.title = title;
	if (draft.notes !== original.notes) patch.notes = draft.notes;
	if (draft.projectId !== original.projectId) patch.projectId = draft.projectId;
	if (draft.sectionId !== original.sectionId) patch.sectionId = draft.sectionId;
	if (!sameStrings(draft.labelIds, original.labelIds)) {
		patch.labelIds = [...draft.labelIds].sort();
	}
	if (draft.priority !== original.priority) patch.priority = draft.priority;

	if (draft.dueDay !== original.dueDay || draft.dueClock !== original.dueClock) {
		if (draft.dueDay === "") {
			patch.dueAt = null;
			patch.dueHasTime = false;
			patch.dueTimezone = null;
		} else {
			const hasTime = draft.dueClock !== "";
			const dueAt = localInstant(draft.dueDay, hasTime ? draft.dueClock : null, timeZone);
			if (dueAt !== null) {
				patch.dueAt = dueAt;
				patch.dueHasTime = hasTime;
				patch.dueTimezone = hasTime ? timeZone : null;
			}
		}
	}

	const deadlineChanged =
		draft.deadlineDay !== original.deadlineDay ||
		draft.deadlineClock !== original.deadlineClock;
	if (deadlineChanged) {
		patch.deadlineAt =
			draft.deadlineDay === ""
				? null
				: localInstant(
						draft.deadlineDay,
						draft.deadlineClock === "" ? null : draft.deadlineClock,
						timeZone,
					);
	}

	if (draft.durationMin !== original.durationMin) {
		const minutes = Number(draft.durationMin);
		patch.durationMin =
			draft.durationMin.trim() === "" || !Number.isFinite(minutes) || minutes <= 0
				? null
				: Math.trunc(minutes);
	}

	return Object.keys(patch).length === 0 ? null : patch;
}

/** The read-only activity block (task 26.4). Presentational, exported for
 *  the SSR pin: the drawer feeds it the fetched rows, the test feeds it a
 *  fixture. */
export function TaskActivityList({
	rows,
	timeZone = VIEW_TIME_ZONE,
}: {
	rows: readonly TaskActivity[];
	timeZone?: string;
}) {
	if (rows.length === 0) {
		return <p className="text-xs text-muted-foreground/60">No activity yet.</p>;
	}
	return (
		<ul data-testid="task-drawer-activity" className="flex flex-col gap-1">
			{rows.map((row) => (
				<li
					key={`${row.at}-${row.kind}`}
					data-activity-kind={row.kind}
					className="flex items-baseline gap-2 text-[11px] text-muted-foreground"
				>
					<bdi className="w-[86px] shrink-0 tabular-nums text-muted-foreground/60">
						{new Intl.DateTimeFormat("en-GB", {
							timeZone,
							day: "numeric",
							month: "short",
							hour: "2-digit",
							minute: "2-digit",
							hourCycle: "h23",
						}).format(new Date(row.at))}
					</bdi>
					<span dir="auto">
						<BidiText text={row.label ?? taskActivityLabel(row.kind)} />
					</span>
				</li>
			))}
		</ul>
	);
}

/** The drawer's key contract: Escape saves and closes (a drawer, not a
 *  trap). Every other key belongs to the field being edited. */
export function taskDrawerKeyAction(event: { key: string }): "save-close" | null {
	return event.key === "Escape" ? "save-close" : null;
}

/** The create input for a subtask under its parent — one level only. */
export interface SubtaskCreateInput {
	parentId: string;
	title: string;
}

export function subtaskCreateInput(parentId: string, title: string): SubtaskCreateInput | null {
	const trimmed = title.trim();
	if (trimmed === "") return null;
	return { parentId, title: trimmed };
}

// ---------------------------------------------------------------------------
// The drawer
// ---------------------------------------------------------------------------

const PRIORITIES = [1, 2, 3, 4] as const;

export interface TaskDrawerProps {
	task: ViewTask | null;
	projects?: readonly Project[];
	sections?: readonly Section[];
	labels?: readonly Label[];
	subtasks?: readonly ViewTask[];
	media?: readonly EntryMedia[];
	activity?: readonly TaskActivity[];
	/** The human-text clock for reminders. */
	now?: Date;
	timeZone?: string;
	onSave?: (patch: TaskDraftPatch) => void | Promise<void>;
	onClose?: () => void;
	onComplete?: (completed: boolean) => void;
	onDelete?: () => void;
	onDuplicate?: () => void;
	onAddSubtask?: (input: SubtaskCreateInput) => void;
	onRemoveSubtask?: (id: string) => void;
	onToggleSubtask?: (id: string, completed: boolean) => void;
	onAddReminder?: (body: ReminderBody) => void;
	onRemoveReminder?: (id: string) => void;
	/** The cloud-wave gates the strip shows on a text-less row. */
	ocrConfigured?: boolean;
	transcribeConfigured?: boolean;
	/** Attach a prepared photo to the task (the surface uploads it). */
	onUploadMedia?: (file: File) => void | Promise<void>;
	onRemoveMedia?: (id: string) => void;
	/** The last write's failure, shown in the drawer instead of vanishing. */
	writeError?: string | null;
	/** A quiet confirmation ("Duplicated — the copy is in Tasks."). */
	writeNotice?: string | null;
}

export function TaskDrawer({
	task,
	projects = [],
	sections = [],
	labels = [],
	subtasks = [],
	media = [],
	activity = [],
	now = new Date(),
	timeZone = VIEW_TIME_ZONE,
	ocrConfigured = false,
	transcribeConfigured = false,
	onSave,
	onClose,
	onComplete,
	onDelete,
	onDuplicate,
	onAddSubtask,
	onRemoveSubtask,
	onToggleSubtask,
	onAddReminder,
	onRemoveReminder,
	onUploadMedia,
	onRemoveMedia,
	writeError = null,
	writeNotice = null,
}: TaskDrawerProps) {
	const [draft, setDraft] = useState<TaskDraft | null>(() =>
		task === null ? null : taskDraftFrom(task, timeZone),
	);
	const draftRef = useRef<TaskDraft | null>(draft);
	draftRef.current = draft;
	const taskRef = useRef(task);
	taskRef.current = task;
	const fileRef = useRef<HTMLInputElement>(null);

	// A different task opens a fresh draft; the same task never loses edits
	// to a refetch (the surface closes the drawer before it refetches).
	const taskId = task?.id ?? null;
	useEffect(() => {
		setDraft(task === null ? null : taskDraftFrom(task, timeZone));
		// Reset on identity, not on every render: an in-flight refetch must not
		// wipe the words in the drawer.
	}, [taskId]);

	// The read-only history (task 26.4): one GET when the drawer opens, and
	// again when the completion stamp changes (the task route wrote a row).
	// The `activity` prop wins when supplied — the SSR/test seam.
	const [history, setHistory] = useState<readonly TaskActivity[] | null>(null);
	const completedAt = task?.completedAt ?? null;
	useEffect(() => {
		if (taskId === null) {
			setHistory(null);
			return;
		}
		let cancelled = false;
		setHistory(null);
		fetch(`/api/waffle/tasks/${encodeURIComponent(taskId)}/activity`, { cache: "no-store" })
			.then((response) =>
				response.ok ? response.json() : Promise.reject(new Error(String(response.status))),
			)
			.then((body: unknown) => {
				if (cancelled || !Array.isArray(body)) return;
				setHistory(body as TaskActivity[]);
			})
			.catch(() => {
				/* offline: the block keeps its quiet empty line */
			});
		return () => {
			cancelled = true;
		};
	}, [taskId, completedAt]);
	const activityRows = activity.length > 0 ? activity : (history ?? []);

	const save = useCallback(() => {
		const currentTask = taskRef.current;
		const currentDraft = draftRef.current;
		if (currentTask === null || currentDraft === null) return;
		const patch = taskDraftPatch(currentTask, currentDraft, timeZone);
		if (patch !== null) void onSave?.(patch);
	}, [onSave, timeZone]);

	useEffect(() => {
		if (taskId === null) return;
		const onKey = (event: KeyboardEvent) => {
			if (taskDrawerKeyAction(event) !== "save-close") return;
			event.stopPropagation();
			save();
			onClose?.();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [taskId, save, onClose]);

	if (task === null || draft === null) return null;

	const set = (patch: Partial<TaskDraft>) => {
		setDraft((current) => (current === null ? current : { ...current, ...patch }));
	};
	const close = () => {
		save();
		onClose?.();
	};
	const projectSections = draft.projectId === null
		? []
		: sections.filter((section) => section.projectId === draft.projectId);

	return (
		<aside
			data-testid="task-drawer"
			aria-label="Task"
			className="fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-border bg-background/95 shadow-2xl backdrop-blur sm:w-[420px]"
			onBlur={(event) => {
				const next = event.relatedTarget as Node | null;
				if (next !== null && event.currentTarget.contains(next)) return;
				save();
			}}
		>
			<div className="flex items-center gap-2 border-b border-border px-3 py-2">
				<span className="text-xs uppercase tracking-widest text-muted-foreground/70">Task</span>
				<span className="ml-auto font-mono text-[11px] text-muted-foreground/50">Saves on close</span>
				<button
					type="button"
					data-testid="task-drawer-close"
					aria-label="Close task"
					onClick={close}
					className="rounded-sm p-1 text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground pointer-coarse:size-11 pointer-coarse:flex pointer-coarse:items-center pointer-coarse:justify-center"
				>
					<XIcon className="size-3.5" />
				</button>
			</div>

			<div className="flex-1 overflow-y-auto px-4 py-3">
				<input
					data-testid="task-drawer-title"
					aria-label="Task title"
					dir="auto"
					value={draft.title}
					onChange={(event) => set({ title: event.target.value })}
					className="lh-input w-full border-0 bg-transparent font-title text-xl tracking-tight text-foreground"
				/>

				<textarea
					data-testid="task-drawer-notes"
					aria-label="Task notes"
					dir="auto"
					rows={3}
					placeholder="Notes"
					value={draft.notes}
					onChange={(event) => set({ notes: event.target.value })}
					className="lh-input mt-2 w-full resize-none rounded-sm bg-transparent px-0 py-1 font-prose text-sm text-foreground placeholder:text-muted-foreground/50"
				/>

				<div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
					<select
						data-testid="task-drawer-project"
						aria-label="Project"
						value={draft.projectId ?? ""}
						onChange={(event) =>
							set({
								projectId: event.target.value === "" ? null : event.target.value,
								sectionId: null,
							})
						}
						className="lh-input rounded-sm bg-transparent px-1.5 py-1 text-xs text-foreground"
					>
						<option value="">No project</option>
						{projects.map((project) => (
							<option key={project.id} value={project.id}>
								{project.name}
							</option>
						))}
					</select>

					<select
						data-testid="task-drawer-section"
						aria-label="Section"
						value={draft.sectionId ?? ""}
						onChange={(event) => set({ sectionId: event.target.value === "" ? null : event.target.value })}
						disabled={projectSections.length === 0}
						className="lh-input rounded-sm bg-transparent px-1.5 py-1 text-xs text-foreground disabled:opacity-50"
					>
						<option value="">No section</option>
						{projectSections.map((section) => (
							<option key={section.id} value={section.id}>
								{section.name}
							</option>
						))}
					</select>
				</div>

				{labels.length > 0 ? (
					<div data-testid="task-drawer-labels" className="mt-3 flex flex-wrap gap-2 text-xs">
						{labels.map((label) => (
							<label key={label.id} className="flex items-center gap-1 text-muted-foreground">
								<input
									type="checkbox"
									data-testid={`task-drawer-label-${label.id}`}
									checked={draft.labelIds.includes(label.id)}
									onChange={(event) =>
										set({
											labelIds: event.target.checked
												? [...draft.labelIds, label.id]
												: draft.labelIds.filter((id) => id !== label.id),
										})
									}
									className="size-3 accent-lh-gold"
								/>
								<span dir="auto">
									<BidiText text={label.name} />
								</span>
							</label>
						))}
					</div>
				) : null}

				<div className="mt-3 flex items-center gap-1" role="group" aria-label="Priority">
					{PRIORITIES.map((priority) => (
						<button
							key={priority}
							type="button"
							data-testid={`task-drawer-priority-${priority}`}
							aria-pressed={draft.priority === priority}
							onClick={() => set({ priority })}
							className={
								draft.priority === priority
									? "rounded-sm border border-border bg-accent px-1.5 py-0.5 text-[11px] text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
									: "rounded-sm border border-transparent px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
							}
						>
							P{priority}
						</button>
					))}
				</div>

				<div className="mt-3 grid grid-cols-2 gap-2 text-xs">
					<label className="flex flex-col gap-0.5 text-muted-foreground/70">
						Due
						<input
							type="date"
							data-testid="task-drawer-due-day"
							value={draft.dueDay}
							onChange={(event) => set({ dueDay: event.target.value })}
							className="lh-input rounded-sm bg-transparent px-1.5 py-1 font-mono text-xs text-foreground"
						/>
					</label>
					<label className="flex flex-col gap-0.5 text-muted-foreground/70">
						Time (optional)
						<input
							type="time"
							data-testid="task-drawer-due-clock"
							value={draft.dueClock}
							onChange={(event) => set({ dueClock: event.target.value })}
							className="lh-input rounded-sm bg-transparent px-1.5 py-1 font-mono text-xs text-foreground"
						/>
					</label>
					<label className="flex flex-col gap-0.5 text-muted-foreground/70">
						Deadline
						<input
							type="date"
							data-testid="task-drawer-deadline-day"
							value={draft.deadlineDay}
							onChange={(event) => set({ deadlineDay: event.target.value })}
							className="lh-input rounded-sm bg-transparent px-1.5 py-1 font-mono text-xs text-foreground"
						/>
					</label>
					<label className="flex flex-col gap-0.5 text-muted-foreground/70">
						Deadline time
						<input
							type="time"
							data-testid="task-drawer-deadline-clock"
							value={draft.deadlineClock}
							onChange={(event) => set({ deadlineClock: event.target.value })}
							className="lh-input rounded-sm bg-transparent px-1.5 py-1 font-mono text-xs text-foreground"
						/>
					</label>
					<label className="flex flex-col gap-0.5 text-muted-foreground/70">
						Duration (min)
						<input
							type="number"
							min={1}
							data-testid="task-drawer-duration"
							value={draft.durationMin}
							onChange={(event) => set({ durationMin: event.target.value })}
							className="lh-input rounded-sm bg-transparent px-1.5 py-1 font-mono text-xs text-foreground"
						/>
					</label>
				</div>

				<div className="mt-4 border-t border-border/60 pt-2">
					<p className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/60">Reminders</p>
					<ReminderEditor
						taskId={task.id}
						reminders={task.reminders ?? []}
						now={now}
						timeZone={timeZone}
						canScheduleRelative={draft.dueDay !== ""}
						onAdd={onAddReminder}
						onRemove={onRemoveReminder}
					/>
				</div>

				<div className="mt-4 border-t border-border/60 pt-2">
					<p className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/60">Subtasks</p>
					<ul className="flex flex-col">
						{subtasks.map((subtask) => (
							<li
								key={subtask.id}
								data-testid={`task-drawer-subtask-${subtask.id}`}
								className="flex min-h-8 items-center gap-2 text-sm"
							>
								<input
									type="checkbox"
									aria-label={`Complete ${subtask.title}`}
									checked={subtask.completedAt !== null}
									disabled={onToggleSubtask === undefined}
									onChange={(event) => onToggleSubtask?.(subtask.id, event.target.checked)}
									className="size-3 accent-lh-gold disabled:opacity-40"
								/>
								<span className="min-w-0 flex-1 truncate" dir="auto">
									<BidiText text={subtask.title} />
								</span>
								<button
									type="button"
									data-testid={`task-drawer-subtask-remove-${subtask.id}`}
									aria-label="Remove subtask"
									onClick={() => onRemoveSubtask?.(subtask.id)}
									className="rounded-sm p-1 text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground pointer-coarse:size-11 pointer-coarse:flex pointer-coarse:items-center pointer-coarse:justify-center"
								>
									<XIcon className="size-3" />
								</button>
							</li>
						))}
					</ul>
					<form
						className="mt-1 flex items-center gap-1"
						onSubmit={(event) => {
							event.preventDefault();
							const field = event.currentTarget.elements.namedItem("subtask") as HTMLInputElement | null;
							const input = subtaskCreateInput(task.id, field?.value ?? "");
							if (input === null) return;
							onAddSubtask?.(input);
							if (field !== null) field.value = "";
						}}
					>
							<input
								name="subtask"
								data-testid="task-drawer-subtask-add"
								aria-label="Add subtask"
								placeholder="Add a step"
								disabled={onAddSubtask === undefined}
								className="lh-input min-w-0 flex-1 rounded-sm bg-transparent px-1.5 py-1 text-xs text-foreground placeholder:text-muted-foreground/50 disabled:opacity-40"
							/>
							<button
								type="submit"
								aria-label="Add subtask"
								disabled={onAddSubtask === undefined}
								className="rounded-sm p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent pointer-coarse:size-11 pointer-coarse:flex pointer-coarse:items-center pointer-coarse:justify-center"
							>
							<PlusIcon className="size-3.5" />
						</button>
					</form>
				</div>

				<div className="mt-4 border-t border-border/60 pt-2">
					<p className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/60">Attachments</p>
					{media.length > 0 ? (
						<MediaStrip
							media={media}
							onRemove={onRemoveMedia}
							ocrConfigured={ocrConfigured}
							transcribeConfigured={transcribeConfigured}
						/>
					) : (
						<p className="text-xs text-muted-foreground/60">No attachments.</p>
					)}
					<input
						ref={fileRef}
						type="file"
						accept="image/png,image/jpeg,image/webp"
						hidden
						data-testid="task-drawer-photo-input"
						onChange={(event) => {
							const file = event.target.files?.[0];
							event.target.value = "";
							if (file === undefined) return;
							void prepareImageFile(file).then((prepared) => onUploadMedia?.(prepared));
						}}
					/>
					<button
						type="button"
						data-testid="task-drawer-photo"
						disabled={onUploadMedia === undefined}
						onClick={() => fileRef.current?.click()}
						className="mt-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-muted-foreground"
					>
						Attach a photo
					</button>
				</div>

				<div className="mt-4 border-t border-border/60 pt-2">
					<p className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/60">Activity</p>
					<TaskActivityList rows={activityRows} timeZone={timeZone} />
				</div>
			</div>

			{writeError === null ? null : (
				<p
					role="alert"
					data-testid="task-drawer-error"
					className="border-t border-border bg-red-500/10 px-3 py-1.5 text-[11px] text-red-300"
				>
					{writeError}
				</p>
			)}
			{writeError !== null || writeNotice === null ? null : (
				<p
					role="status"
					data-testid="task-drawer-notice"
					className="border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground"
				>
					{writeNotice}
				</p>
			)}
			<div className="flex items-center gap-2 border-t border-border px-3 py-2 text-[11px]">
				<button
					type="button"
					data-testid="task-drawer-complete"
					disabled={onComplete === undefined}
					title={onComplete === undefined ? "Not available on this screen" : undefined}
					onClick={() => onComplete?.(task.completedAt === null)}
					className="rounded-sm border border-border/60 px-2 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent pointer-coarse:min-h-11 pointer-coarse:px-3"
				>
					{task.completedAt === null ? "Complete" : "Uncomplete"}
				</button>
				<button
					type="button"
					data-testid="task-drawer-duplicate"
					disabled={onDuplicate === undefined}
					title={onDuplicate === undefined ? "Not available on this screen" : undefined}
					onClick={() => onDuplicate?.()}
					className="rounded-sm px-2 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent pointer-coarse:min-h-11 pointer-coarse:px-3"
				>
					Duplicate
				</button>
				<button
					type="button"
					data-testid="task-drawer-delete"
					disabled={onDelete === undefined}
					title={onDelete === undefined ? "Not available on this screen" : undefined}
					onClick={() => onDelete?.()}
					className="ml-auto rounded-sm px-2 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
				>
					Delete
				</button>
			</div>
		</aside>
	);
}

/** The media upload key mint (one key per upload, the write law). */
export function taskMediaKey(): string {
	return newOutboxKey();
}

/** The upload helper a surface uses for a task attachment. */
export async function uploadTaskMedia(
	taskId: string,
	file: File,
	key = taskMediaKey(),
): Promise<EntryMedia> {
	return uploadMediaFile("task", taskId, file, key);
}
