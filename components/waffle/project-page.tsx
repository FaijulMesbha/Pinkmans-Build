"use client";

/**
 * ONE PROJECT (owner, 2026-11-03) — the page the sidebar's project rows
 * have linked to since segment 06 without anything behind the URL.
 *
 * This is the "manage" half the owner asked for: rename in place, archive
 * (with the store's two-step refusal when live tasks exist), add a task
 * straight into the project, and open any row in the same TaskDrawer the
 * Tasks page uses. It deliberately does NOT re-implement the board or saved
 * views — those stay on /tasks; a project is a filtered task list with a
 * name and a lifecycle.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon, ArchiveIcon, CheckIcon, PencilIcon, PlusIcon } from "lucide-react";

import { useServerEvent } from "@/components/server-events";
import { TaskDrawer, uploadTaskMedia } from "@/components/waffle/task-drawer";
import { adoptMedia, mediaListUrl, type MediaListBody } from "@/components/waffle/media-strip";
import { TaskList } from "@/components/waffle/task-list";
import { duplicatePayload } from "@/components/waffle/task-copy";
import { sendWrite } from "@/components/waffle/write";
import { buildTaskRows, type EntryMedia, type Label, type Project, type Section, type ViewTask } from "@/src/core";

interface TasksBody {
	tasks?: ViewTask[];
}

const readJson = async <T,>(url: string): Promise<T | null> => {
	try {
		const response = await fetch(url, { cache: "no-store" });
		return response.ok ? ((await response.json()) as T) : null;
	} catch {
		return null;
	}
};

const write = (url: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) =>
	sendWrite(url, { method, body });

export function ProjectSurface({ projectId }: { projectId: string }) {
	const router = useRouter();
	const [project, setProject] = useState<Project | null>(null);
	const [tasks, setTasks] = useState<ViewTask[]>([]);
	const [projects, setProjects] = useState<Project[]>([]);
	const [labels, setLabels] = useState<Label[]>([]);
	const [sections, setSections] = useState<Section[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [writeError, setWriteError] = useState<string | null>(null);
	const [media, setMedia] = useState<EntryMedia[]>([]);
	const [ml, setMl] = useState({ ocr: false, transcript: false });
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [renaming, setRenaming] = useState(false);
	const [draftName, setDraftName] = useState("");
	const [savingName, setSavingName] = useState(false);
	const [newTask, setNewTask] = useState("");
	const [addingTask, setAddingTask] = useState(false);
	const [archiveStep, setArchiveStep] = useState<0 | 1 | 2>(0);

	const refresh = useCallback(async () => {
		const [projectBody, taskBody, projectBodyAll, labelBody, sectionBody] = await Promise.all([
			readJson<Project>(`/api/waffle/projects/${encodeURIComponent(projectId)}`),
			readJson<TasksBody>(
				`/api/waffle/tasks?projectId=${encodeURIComponent(projectId)}&limit=500&includeArchived=0`,
			),
			readJson<Project[]>("/api/waffle/projects?includeArchived=0"),
			readJson<Label[]>("/api/waffle/labels"),
			readJson<Section[]>("/api/waffle/sections"),
		]);
		if (projectBody === null) {
			setError("This project does not exist, or was archived.");
			return;
		}
		setProject(projectBody);
		setDraftName((previous) => (previous === "" ? projectBody.name : previous));
		setTasks(taskBody?.tasks ?? []);
		setProjects(projectBodyAll ?? []);
		setLabels(labelBody ?? []);
		setSections(sectionBody ?? []);
		setError(null);
	}, [projectId]);

	useEffect(() => {
		void refresh();
	}, [refresh]);
	useServerEvent("waffle-changed", () => {
		void refresh();
	});

	const open = useMemo(() => tasks.filter((task) => task.completedAt === null), [tasks]);
	const rows = useMemo(() => buildTaskRows(open, { projects, labels }), [open, projects, labels]);
	const selected = selectedId === null ? null : (tasks.find((task) => task.id === selectedId) ?? null);

	const report = useCallback((result: { ok: boolean; message?: string }) => {
		setWriteError(result.ok ? null : (result.message ?? "The write was refused."));
	}, []);

	const complete = useCallback(
		async (taskId: string, completed = true) => {
			report(await write(`/api/waffle/tasks/${encodeURIComponent(taskId)}/complete`, "POST", { completed }));
			await refresh();
		},
		[refresh, report],
	);

	// The drawer shows a task's attachments; fetch them when the row changes.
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

	const save = useCallback(
		async (patch: object) => {
			if (selected === null) return;
			report(await write(`/api/waffle/tasks/${encodeURIComponent(selected.id)}`, "PATCH", patch));
			await refresh();
		},
		[selected, refresh, report],
	);

	const removeTask = useCallback(async () => {
		if (selected === null) return;
		const id = selected.id;
		setSelectedId(null);
		report(await write(`/api/waffle/tasks/${encodeURIComponent(id)}`, "DELETE"));
		await refresh();
	}, [selected, refresh, report]);

	const duplicateTask = useCallback(async () => {
		if (selected === null) return;
		report(await write("/api/waffle/tasks", "POST", duplicatePayload(selected)));
		await refresh();
	}, [selected, refresh, report]);

	const addSubtask = useCallback(
		async (input: { parentId: string; title: string }) => {
			report(await write("/api/waffle/tasks", "POST", input));
			await refresh();
		},
		[refresh, report],
	);

	const removeSubtask = useCallback(
		async (id: string) => {
			report(await write(`/api/waffle/tasks/${encodeURIComponent(id)}`, "DELETE"));
			await refresh();
		},
		[refresh, report],
	);

	const toggleSubtask = useCallback(
		async (id: string, completed: boolean) => {
			report(await write(`/api/waffle/tasks/${encodeURIComponent(id)}/complete`, "POST", { completed }));
			await refresh();
		},
		[refresh, report],
	);

	const addReminder = useCallback(
		async (body: object) => {
			report(await write("/api/waffle/reminders", "POST", body));
			await refresh();
		},
		[refresh, report],
	);

	const removeReminder = useCallback(
		async (id: string) => {
			report(await write(`/api/waffle/reminders/${encodeURIComponent(id)}`, "DELETE"));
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
			report(await write(`/api/waffle/media/${encodeURIComponent(id)}`, "DELETE"));
			adoptMedia(await readJson<MediaListBody>(mediaListUrl("task", selected.id)), setMedia, setMl);
		},
		[selected, report],
	);

	const rename = useCallback(async () => {
		const name = draftName.trim();
		if (name === "" || savingName) return;
		setSavingName(true);
		const response = await write(
			`/api/waffle/projects/${encodeURIComponent(projectId)}`,
			"PATCH",
			{ name },
		).catch(() => null);
		setSavingName(false);
		if (response?.ok) {
			setRenaming(false);
			await refresh();
		} else {
			setError("The name could not be saved.");
		}
	}, [draftName, savingName, projectId, refresh]);

	/** Two-step archive: the store refuses while live tasks exist, and the
	 *  second press offers the cascade the refusal names. */
	const archive = useCallback(async () => {
		if (archiveStep === 0) {
			setArchiveStep(1);
			return;
		}
		const cascade = archiveStep === 2;
		const response = await fetch(
			`/api/waffle/projects/${encodeURIComponent(projectId)}${cascade ? "?cascade=1" : ""}`,
			{ method: "DELETE" },
		).catch(() => null);
		if (response?.ok) {
			router.push("/tasks");
			return;
		}
		if (response?.status === 400) {
			setArchiveStep(2);
			setError(
				`${project?.name ?? "This project"} still has open tasks. Press again to archive the project and its tasks together.`,
			);
			return;
		}
		setError("The project could not be archived.");
		setArchiveStep(0);
	}, [archiveStep, projectId, project, router]);

	const addTask = useCallback(async () => {
		const title = newTask.trim();
		if (title === "" || addingTask) return;
		setAddingTask(true);
		const response = await write("/api/waffle/tasks", "POST", { title, projectId }).catch(() => null);
		setAddingTask(false);
		if (response?.ok) {
			setNewTask("");
			await refresh();
		} else {
			setError("The task could not be added.");
		}
	}, [newTask, addingTask, projectId, refresh]);

	if (project === null) {
		return (
			<div className="mx-auto w-full max-w-3xl px-4 pb-10 pt-6 sm:px-6">
				<Link href="/tasks" className="text-xs text-muted-foreground hover:text-foreground">
					← Tasks
				</Link>
				<p data-testid="project-missing" className="mt-6 text-sm text-muted-foreground">
					{error ?? "Loading the project…"}
				</p>
			</div>
		);
	}

	return (
		<div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pb-10 pt-6 sm:px-6" data-testid="project-page">
			<header className="flex flex-col gap-2 px-2">
				<Link
					href="/tasks"
					className="flex w-fit items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
				>
					<ArrowLeftIcon className="size-3" aria-hidden="true" />
					Tasks
				</Link>
				<div className="flex items-baseline justify-between gap-3">
					{renaming ? (
						<form
							className="flex min-w-0 flex-1 items-center gap-1.5"
							onSubmit={(event) => {
								event.preventDefault();
								void rename();
							}}
						>
							<input
								value={draftName}
								onChange={(event) => setDraftName(event.target.value)}
								aria-label="Project name"
								data-testid="project-name-input"
								disabled={savingName}
								className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 font-title text-xl tracking-tight text-foreground outline-none focus:border-ring"
							/>
							<button
								type="submit"
								data-testid="project-rename-save"
								aria-label="Save name"
								className="rounded-md border p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								<CheckIcon className="size-4" aria-hidden="true" />
							</button>
							<button
								type="button"
								aria-label="Cancel rename"
								onClick={() => {
									setRenaming(false);
									setDraftName(project.name);
								}}
								className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								Cancel
							</button>
						</form>
					) : (
						<div className="flex min-w-0 items-center gap-2">
							<h1 className="min-w-0 truncate font-title text-2xl tracking-tight" data-testid="project-name">
								{project.name}
							</h1>
							<button
								type="button"
								data-testid="project-rename"
								aria-label="Rename project"
								title="Rename"
								onClick={() => {
									setDraftName(project.name);
									setRenaming(true);
								}}
								className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<PencilIcon className="size-3.5" aria-hidden="true" />
							</button>
						</div>
					)}
					<span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground" data-testid="project-count">
						{open.length} open
					</span>
				</div>
				<div className="flex items-center gap-2">
					<span className="rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
						{project.kind === "area" ? "Area" : "Project"}
					</span>
					<button
						type="button"
						data-testid="project-archive"
						onClick={() => void archive()}
						className="ml-auto flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<ArchiveIcon className="size-3" aria-hidden="true" />
						{archiveStep === 0
							? "Archive"
							: archiveStep === 1
								? "Press again to archive"
								: "Archive project + tasks"}
					</button>
				</div>
			</header>

			{error !== null ? (
				<p data-testid="project-error" className="px-2 text-xs text-muted-foreground">
					{error}
				</p>
			) : null}

			<form
				className="mx-2 flex items-center gap-1.5"
				onSubmit={(event) => {
					event.preventDefault();
					void addTask();
				}}
			>
				<input
					value={newTask}
					onChange={(event) => setNewTask(event.target.value)}
					placeholder={`Add a task to ${project.name}…`}
					aria-label="New task"
					data-testid="project-new-task"
					disabled={addingTask}
					className="min-w-0 flex-1 rounded-md border bg-background px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-ring pointer-coarse:min-h-11"
				/>
				<button
					type="submit"
					data-testid="project-add-task"
					disabled={addingTask || newTask.trim() === ""}
					className="flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11"
				>
					<PlusIcon className="size-3.5" aria-hidden="true" />
					Add
				</button>
			</form>

			<TaskList
				rows={rows}
				activeId={selectedId}
				onOpen={(row) => setSelectedId(row.task.id)}
				onComplete={(row) => void complete(row.task.id)}
				empty="Nothing open in this project. Add a task above."
			/>

			<TaskDrawer
				task={selected}
				projects={projects}
				sections={sections}
				labels={labels}
				subtasks={tasks.filter((task) => task.parentId === selected?.id)}
				media={media}
				ocrConfigured={ml.ocr}
				transcribeConfigured={ml.transcript}
				onSave={(patch) => void save(patch)}
				onClose={() => setSelectedId(null)}
				onComplete={(completed) => {
					if (selected !== null) void complete(selected.id, completed);
				}}
				onDelete={() => void removeTask()}
				onDuplicate={() => void duplicateTask()}
				onAddSubtask={(input) => void addSubtask(input)}
				onRemoveSubtask={(id) => void removeSubtask(id)}
				onToggleSubtask={(id, completed) => void toggleSubtask(id, completed)}
				onAddReminder={(body) => void addReminder(body)}
				onRemoveReminder={(id) => void removeReminder(id)}
				onUploadMedia={(file) => void uploadMedia(file)}
				onRemoveMedia={(id) => void removeMedia(id)}
				writeError={writeError}
			/>
		</div>
	);
}
