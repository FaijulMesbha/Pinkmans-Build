"use client";

/**
 * `/tasks` — THE FULL OPEN-TASK LIST (mounted 2026-11-01; board and saved
 * views mounted in segment 26.2).
 *
 * Why this page exists: the sidebar has linked `/tasks` since segment 06, but
 * the ownership matrix gave no segment a page for segment 10's board/list, so
 * the route 404'd and undated tasks had no home outside Inbox. This is the
 * connected half (fetch + drawer + writes); `TasksView` is the pure half.
 *
 * Two mounted views share ONE fetch: the compact List/Board toggle in the
 * header switches between `TaskList` and `BoardView`; the board reads the
 * sections this page already fetched, and a drop posts the existing move
 * route exactly once. Saved views are segment 10's manager, wired to the
 * existing pure helpers: create from the current (empty) filter, apply a
 * saved filter to the list, pin/hide/reorder through the views route.
 *
 * It deliberately shows OPEN tasks only — completed ones are counted in the
 * header, and the store keeps them (the Today view and Inbox remain the
 * history surfaces). Live refresh rides the same `waffle-changed` event every
 * other surface uses.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { redirect } from "next/navigation";

import { useGuestMode } from "@/components/guest-mode";
import { useServerEvent } from "@/components/server-events";
import { TaskDrawer, uploadTaskMedia } from "@/components/waffle/task-drawer";
import { adoptMedia, mediaListUrl, type MediaListBody } from "@/components/waffle/media-strip";
import { moveTaskOnBoard } from "@/components/waffle/board-view";
import { duplicatePayload } from "@/components/waffle/task-copy";
import { sendWrite } from "@/components/waffle/write";
import {
	SavedViews,
	createSavedView,
	isViewHidden,
	patchSavedView,
	reorderedViews,
	withHidden,
	type SavedViewFilter,
} from "@/components/waffle/saved-views";
import { TasksView, type TasksViewMode } from "@/components/waffle/tasks-view";
import {
	applyTaskView,
	buildTaskRows,
	compileTaskView,
	type EntryMedia,
	type Label,
	type Project,
	type SavedView,
	type Section,
	type ViewTask,
} from "@/src/core";

const TASKS_URL = "/api/waffle/tasks?limit=500&includeArchived=0";
const PROJECTS_URL = "/api/waffle/projects?includeArchived=0";
const LABELS_URL = "/api/waffle/labels";
const SECTIONS_URL = "/api/waffle/sections";
const VIEWS_URL = "/api/waffle/views";

/** The current filter of this surface (no filters yet): the empty view is
 *  "all open tasks", and that is exactly what "save this filter" records. */
const CURRENT_FILTER: SavedViewFilter = {
	projectId: null,
	labelIds: [],
	priorities: [],
	dueFrom: null,
	dueTo: null,
	q: "",
};

async function readJson<T>(url: string): Promise<T | null> {
	try {
		const response = await fetch(url, { cache: "no-store" });
		if (!response.ok) return null;
		return (await response.json()) as T;
	} catch {
		return null;
	}
}

/** One task write with the design's per-write idempotency key. The result is
 *  returned so a refusal reaches the drawer (see components/waffle/write). */
function taskWrite(path: string, body?: unknown, method: "POST" | "PATCH" = "POST") {
	return sendWrite(path, { method, body });
}

export default function TasksPage() {
	return <TasksSurface />;
}

function TasksSurface() {
	const [tasks, setTasks] = useState<ViewTask[] | null>(null);
	const [projects, setProjects] = useState<Project[]>([]);
	const [labels, setLabels] = useState<Label[]>([]);
	const [sections, setSections] = useState<Section[]>([]);
	const [views, setViews] = useState<SavedView[]>([]);
	const [mode, setMode] = useState<TasksViewMode>("list");
	const [activeViewId, setActiveViewId] = useState<string | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [writeError, setWriteError] = useState<string | null>(null);
	const [media, setMedia] = useState<EntryMedia[]>([]);
	const [ml, setMl] = useState({ ocr: false, transcript: false });

	const refresh = useCallback(async () => {
		const [taskBody, projectBody, labelBody, sectionBody, viewBody] = await Promise.all([
			readJson<{ tasks?: ViewTask[] }>(TASKS_URL),
			readJson<Project[]>(PROJECTS_URL),
			readJson<Label[]>(LABELS_URL),
			readJson<Section[]>(SECTIONS_URL),
			readJson<SavedView[]>(VIEWS_URL),
		]);
		if (taskBody === null) {
			setTasks((previous) => previous ?? []);
			setError("Could not load your tasks yet.");
			return;
		}
		setTasks(taskBody.tasks ?? []);
		setProjects(projectBody ?? []);
		setLabels(labelBody ?? []);
		setSections(sectionBody ?? []);
		setViews(viewBody ?? []);
		setError(null);
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	// The sidebar links to /tasks?view=<id>. Never the app router's
	// useSearchParams here: its identity is stable, so a pinned view clicked
	// while already on /tasks was ignored (acceptance defect). The contract
	// is the param's VALUE — so the address is re-read on popstate
	// (back/forward) AND after a client-router pushState/replaceState, and
	// compared by value as well: the same view clicked twice is a no-op.
	useEffect(() => {
		const read = () => {
			const next = new URLSearchParams(window.location.search).get("view");
			setActiveViewId((previous) => (previous === next ? previous : next));
		};
		read();
		// Review fix: a popstate WITHOUT a URL change (some WebViews restore
		// the page and fire it bare) reads "" above and clears a view the
		// address still names — anchor the read to the last address seen.
		let lastSearch: string = window.location.search;
		const follow = () => {
			const search = window.location.search;
			if (search === lastSearch) return;
			lastSearch = search;
			read();
		};
		window.addEventListener("popstate", follow);
		const push = history.pushState.bind(history);
		const replace = history.replaceState.bind(history);
		const announce = () => {
			lastSearch = window.location.search;
			window.dispatchEvent(new CustomEvent("waffle-url"));
		};
		history.pushState = (...args) => {
			push(...args);
			announce();
		};
		history.replaceState = (...args) => {
			replace(...args);
			announce();
		};
		window.addEventListener("waffle-url", read);
		return () => {
			window.removeEventListener("popstate", follow);
			window.removeEventListener("waffle-url", read);
			history.pushState = push;
			history.replaceState = replace;
		};
	}, []);

	useServerEvent("waffle-changed", () => {
		void refresh();
	});

	const open = useMemo(() => (tasks ?? []).filter((task) => task.completedAt === null), [tasks]);
	const doneCount = (tasks ?? []).length - open.length;
	const activeView =
		activeViewId === null ? null : (views.find((view) => view.id === activeViewId) ?? null);
	// A saved view filters exactly what it was created from — the same pure
	// compiler the store's opaque config feeds.
	const shown = useMemo(
		() =>
			activeView === null
				? open
				: applyTaskView(open, compileTaskView(activeView.config)),
		[open, activeView],
	);
	const rows = useMemo(
		() => buildTaskRows(shown, { projects, labels }),
		[shown, projects, labels],
	);
	const selected = selectedId === null
		? null
		: ((tasks ?? []).find((task) => task.id === selectedId) ?? null);

	// The drawer shows a task's attachments; fetch them when the row changes
	// (and clear them on close so the next task never shows stale photos).
	useEffect(() => {
		if (selectedId === null) {
			setMedia([]);
			return;
		}
		let cancelled = false;
		void readJson<MediaListBody>(mediaListUrl("task", selectedId)).then((body) => {
			if (!cancelled) adoptMedia(body, setMedia, setMl);
		});
		return () => {
			cancelled = true;
		};
	}, [selectedId]);

	const report = useCallback((result: { ok: boolean; message?: string }) => {
		setWriteError(result.ok ? null : (result.message ?? "The write was refused."));
	}, []);

	const save = useCallback(
		async (patch: object) => {
			if (selected === null) return;
			const result = await taskWrite(`/api/waffle/tasks/${encodeURIComponent(selected.id)}`, patch, "PATCH");
			report(result);
			await refresh();
		},
		[selected, refresh, report],
	);

	const complete = useCallback(
		async (taskId: string, completed = true) => {
			const result = await taskWrite(`/api/waffle/tasks/${encodeURIComponent(taskId)}/complete`, { completed });
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const remove = useCallback(async () => {
		if (selected === null) return;
		const id = selected.id;
		setSelectedId(null);
		const result = await sendWrite(`/api/waffle/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
		report(result);
		await refresh();
	}, [selected, refresh, report]);

	const duplicate = useCallback(async () => {
		if (selected === null) return;
		const result = await taskWrite("/api/waffle/tasks", duplicatePayload(selected));
		report(result);
		await refresh();
	}, [selected, refresh, report]);

	const addSubtask = useCallback(
		async (input: { parentId: string; title: string }) => {
			const result = await taskWrite("/api/waffle/tasks", input);
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const removeSubtask = useCallback(
		async (id: string) => {
			const result = await sendWrite(`/api/waffle/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const toggleSubtask = useCallback(
		async (id: string, completed: boolean) => {
			const result = await sendWrite(`/api/waffle/tasks/${encodeURIComponent(id)}/complete`, {
				body: { completed },
			});
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const addReminder = useCallback(
		async (body: object) => {
			const result = await taskWrite("/api/waffle/reminders", body);
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const removeReminder = useCallback(
		async (id: string) => {
			const result = await sendWrite(`/api/waffle/reminders/${encodeURIComponent(id)}`, { method: "DELETE" });
			report(result);
			await refresh();
		},
		[refresh, report],
	);

	const uploadMedia = useCallback(
		async (file: File) => {
			if (selected === null) return;
			try {
				await uploadTaskMedia(selected.id, file);
				setWriteError(null);
			} catch {
				setWriteError("The photo could not be attached.");
			}
			adoptMedia(await readJson<MediaListBody>(mediaListUrl("task", selected.id)), setMedia, setMl);
		},
		[selected],
	);

	const removeMedia = useCallback(
		async (id: string) => {
			if (selected === null) return;
			setMedia((current) => current.filter((row) => row.id !== id));
			const result = await sendWrite(`/api/waffle/media/${encodeURIComponent(id)}`, { method: "DELETE" });
			report(result);
			adoptMedia(await readJson<MediaListBody>(mediaListUrl("task", selected.id)), setMedia, setMl);
		},
		[selected, report],
	);

	/** One drop, one move request (the board's optimistic patch rolls back on
	 *  a refusal, so only an accepted move refetches). */
	const move = useCallback(
		async (taskId: string, section: Section | null): Promise<boolean> => {
			const task = (tasks ?? []).find((candidate) => candidate.id === taskId) ?? null;
			const accepted = await moveTaskOnBoard(taskId, {
				projectId: task?.projectId ?? null,
				sectionId: section?.id ?? null,
			});
			if (accepted) await refresh();
			return accepted;
		},
		[tasks, refresh],
	);

	const createView = useCallback(
		async (name: string, filter: SavedViewFilter) => {
			await createSavedView(name, filter).catch(() => null);
			await refresh();
		},
		[refresh],
	);

	const togglePin = useCallback(
		async (view: SavedView) => {
			await patchSavedView(view.id, { pinned: !view.pinned });
			await refresh();
		},
		[refresh],
	);

	const toggleHidden = useCallback(
		async (view: SavedView) => {
			const next = withHidden(view, !isViewHidden(view));
			await patchSavedView(view.id, { config: next.config });
			await refresh();
		},
		[refresh],
	);

	const reorder = useCallback(
		async (view: SavedView, beforeId: string | null) => {
			setViews((previous) => reorderedViews(previous, view.id, beforeId));
			await patchSavedView(view.id, { beforeId });
			await refresh();
		},
		[refresh],
	);

	// GUEST SESSION: Waffle is owner data — the guest lands on /graph. This
	// page is a CLIENT component (unlike the other Waffle pages' server
	// shells), so the guard is the context flag + a client redirect, NOT
	// isGuestMode() — importing the @/src/server barrel here would drag
	// node:fs into the browser bundle. Placed after every hook (unconditional
	// hook order) and before the return: the thrown redirect means no commit,
	// so the fetch effects below never fire for a guest.
	const guest = useGuestMode();
	if (guest) redirect("/graph");

	return (
		<>
			{error === null ? null : (
				<p data-testid="tasks-error" className="px-6 pt-4 text-xs text-muted-foreground">
					{error}
				</p>
			)}
			<TasksView
				rows={rows}
				openCount={shown.length}
				doneCount={doneCount}
				activeId={selectedId}
				mode={mode}
				onModeChange={setMode}
				tasks={shown}
				sections={sections}
				projects={projects}
				labels={labels}
				onMove={move}
				onOpen={(row) => setSelectedId(row.task.id)}
				onComplete={(row) => void complete(row.task.id)}
			/>
			{activeView === null ? null : (
				<div className="mx-auto -mt-2 flex w-full max-w-3xl items-center gap-2 px-4 text-xs text-muted-foreground sm:px-6">
					<span data-testid="tasks-active-view">
						View: <span className="text-foreground">{activeView.name}</span>
					</span>
					<button
						type="button"
						data-testid="tasks-clear-view"
						onClick={() => setActiveViewId(null)}
						className="rounded-sm px-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-2"
					>
						Clear
					</button>
				</div>
			)}
			<div className="mx-auto w-full max-w-3xl px-4 pb-10 sm:px-6">
				<SavedViews
					views={views}
					filter={CURRENT_FILTER}
					onOpen={(view) => setActiveViewId(view.id)}
					onCreate={(name, filter) => void createView(name, filter)}
					onTogglePin={(view) => void togglePin(view)}
					onToggleHidden={(view) => void toggleHidden(view)}
					onReorder={(view, beforeId) => void reorder(view, beforeId)}
				/>
			</div>
			<TaskDrawer
				task={selected}
				projects={projects}
				sections={sections}
				labels={labels}
				subtasks={(tasks ?? []).filter((task) => task.parentId === selected?.id)}
				media={media}
				ocrConfigured={ml.ocr}
				transcribeConfigured={ml.transcript}
				onSave={(patch) => void save(patch)}
				onClose={() => setSelectedId(null)}
				onComplete={(completed) => {
					if (selected !== null) void complete(selected.id, completed);
				}}
				onDelete={() => void remove()}
				onDuplicate={() => void duplicate()}
				onAddSubtask={(input) => void addSubtask(input)}
				onRemoveSubtask={(id) => void removeSubtask(id)}
				onToggleSubtask={(id, completed) => void toggleSubtask(id, completed)}
				onAddReminder={(body) => void addReminder(body)}
				onRemoveReminder={(id) => void removeReminder(id)}
				onUploadMedia={(file) => void uploadMedia(file)}
				onRemoveMedia={(id) => void removeMedia(id)}
				writeError={writeError}
			/>
		</>
	);
}
