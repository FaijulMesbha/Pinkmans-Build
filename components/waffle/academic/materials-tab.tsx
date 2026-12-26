"use client";

/**
 * THE COURSE MATERIALS TAB (segment 23, tasks 23.5/23.6; addendum L5/L6).
 *
 * One course's shelf: upload a book/slides/notes/study plan, watch it
 * parse, read the parsed text, delete it, or start a teaching session on
 * it. The tab NEVER runs graph extraction — a material is a file plus
 * deterministic segments (the whole point of L5), and the teacher reads the
 * stored `text.md` through the agent's own tools.
 *
 * PRESENTATIONAL FIRST: `MaterialsPanel` renders rows, the upload control
 * and the actions from props, so the pins (rows, status, upload payload,
 * the Teach-this text) run without a DOM. `MaterialsTab` is the thin
 * connected shell — one list read, `waffle-changed` refetch (notify →
 * fetch), and the actions.
 *
 * TEACH THIS creates a real chat through the existing chat API and sends
 * the fixed instruction as its first message by navigating to
 * `/chat/<id>?prompt=…` (the composer's first-send path). The instruction
 * carries the title, the course, the language and the ABSOLUTE text path,
 * and tells the teacher to ask where to start and to read the file itself.
 *
 * BIDI (segment 22, L3): the material title, the segment text and the
 * labels are prose and carry `dir="auto"`; the upload/kind/language chrome
 * is LTR.
 */

import {
	BookOpenIcon,
	CalendarRangeIcon,
	PresentationIcon,
	StickyNoteIcon,
	Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useServerEvent } from "@/components/server-events";
import { newOutboxKey } from "@/lib/outbox";
import { cn } from "@/lib/utils";
import type {
	Course,
	Material,
	MaterialKind,
	MaterialLanguage,
	MaterialSegment,
} from "@/src/core";

// ---------------------------------------------------------------------------
// Vocabulary + pure builders (the testable centre)
// ---------------------------------------------------------------------------

export const MATERIAL_KIND_ORDER: readonly MaterialKind[] = ["book", "slides", "notes", "study_plan"];

export const MATERIAL_KIND_LABEL: Record<MaterialKind, string> = {
	book: "Book",
	slides: "Slides",
	notes: "Notes",
	study_plan: "Study plan",
};

export function materialKindLabel(kind: string): string {
	return MATERIAL_KIND_LABEL[kind as MaterialKind] ?? kind;
}

/** The three teaching languages, plus "none" (L7's vocabulary). */
export const MATERIAL_LANGUAGE_ORDER: readonly MaterialLanguage[] = ["ar", "ms", "en"];

export const MATERIAL_LANGUAGE_LABEL: Record<MaterialLanguage, string> = {
	ar: "Arabic",
	ms: "Bahasa Melayu",
	en: "English",
};

export function languageLabel(language: MaterialLanguage | null | undefined): string {
	return language === null || language === undefined ? "No language" : MATERIAL_LANGUAGE_LABEL[language];
}

/** The one-line status: a failed parse keeps its message visible. */
export function materialStatusLabel(
	material: Pick<Material, "status" | "parseError">,
): string {
	if (material.status === "failed") {
		return material.parseError === null || material.parseError === ""
			? "failed"
			: `failed — ${material.parseError}`;
	}
	return material.status;
}

/** "42 pages · Arabic · parsed" — the mono meta line under a row's title. */
export function materialMetaLine(material: Material): string {
	const pages = material.pages === null ? null : `${material.pages} ${material.pages === 1 ? "page" : "pages"}`;
	return [pages, languageLabel(material.language), materialStatusLabel(material)]
		.filter((part): part is string => part !== null)
		.join(" · ");
}

/** A row's kind icon (design: mono chrome, no colour decoration). */
export function MaterialKindIcon({ kind }: { kind: string }) {
	const shared = { className: "h-3.5 w-3.5 shrink-0 text-muted-foreground", "aria-hidden": true } as const;
	if (kind === "slides") return <PresentationIcon {...shared} />;
	if (kind === "notes") return <StickyNoteIcon {...shared} />;
	if (kind === "study_plan") return <CalendarRangeIcon {...shared} />;
	return <BookOpenIcon {...shared} />;
}

/** The title a browser file suggests: its name without the extension. */
export function titleFromFilename(name: string): string {
	return name.replace(/\.[a-z0-9]{1,8}$/iu, "").trim() || name;
}

export interface MaterialUploadDraft {
	file: File;
	kind: MaterialKind;
	language: MaterialLanguage | null;
	/** Blank → the file name supplies the title. */
	title: string;
}

/** The exact multipart body `POST /api/waffle/materials` expects. */
export function buildMaterialUploadForm(courseId: string, draft: MaterialUploadDraft): FormData {
	const form = new FormData();
	form.append("courseId", courseId);
	form.append("kind", draft.kind);
	form.append("title", draft.title.trim() === "" ? titleFromFilename(draft.file.name) : draft.title.trim());
	if (draft.language !== null) form.append("language", draft.language);
	form.append("file", draft.file);
	return form;
}

export interface TeachThisInput {
	material: Pick<Material, "title" | "language" | "textPath">;
	course: Pick<Course, "code" | "title"> | null;
}

/**
 * The FIXED first message of a Teach-this session. Short on purpose: the
 * teacher should spend its turn reading the book, not a prompt.
 */
export function teachThisMessage({ material, course }: TeachThisInput): string {
	const lines = [
		`Teach me from "${material.title}".`,
		`Course: ${course === null ? "none" : `${course.code} — ${course.title}`}`,
		`Language: ${languageLabel(material.language)}`,
		`Text file: ${material.textPath ?? "(not parsed yet)"}`,
		"Ask the learner which chapter/page to start with; read the file yourself and teach from it.",
	];
	return lines.join("\n");
}

/** The chat URL the Teach-this action navigates to. */
export function teachThisChatUrl(chatId: string, message: string): string {
	return `/chat/${encodeURIComponent(chatId)}?prompt=${encodeURIComponent(message)}`;
}

export function materialDetailUrl(id: string): string {
	return `/api/waffle/materials/${encodeURIComponent(id)}`;
}

export function materialParseUrl(id: string): string {
	return `${materialDetailUrl(id)}/parse`;
}

export function materialListUrl(courseId: string): string {
	return `/api/waffle/materials?courseId=${encodeURIComponent(courseId)}`;
}

/** The course-language endpoint (see the route's file comment for why it is
 *  materials-owned). Returns the updated course, or null when it failed. */
export async function setCourseLanguage(
	request: typeof fetch,
	courseId: string,
	language: MaterialLanguage | null,
): Promise<Course | null> {
	try {
		const response = await request("/api/waffle/materials/course-language", {
			method: "PATCH",
			headers: {
				"content-type": "application/json",
				"Idempotency-Key": newOutboxKey(),
			},
			body: JSON.stringify({ courseId, language }),
		});
		if (!response.ok) return null;
		return (await response.json()) as Course;
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// The course header's language selector
// ---------------------------------------------------------------------------

export interface CourseLanguageSelectProps {
	course: Pick<Course, "language">;
	onChange: (language: MaterialLanguage | null) => void;
}

/** `ar` / `ms` / `en` / none on the course header; new materials inherit it. */
export function CourseLanguageSelect({ course, onChange }: CourseLanguageSelectProps) {
	const value = course.language ?? "";
	return (
		<label className="ml-auto flex shrink-0 items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
			<span>Language</span>
			<select
				data-testid="course-language"
				aria-label="Course language"
				value={value}
				onChange={(event) => {
					const next = event.target.value;
					onChange(next === "" ? null : (next as MaterialLanguage));
				}}
				className="rounded-sm border border-border/60 bg-transparent px-1.5 py-0.5 text-[11px] normal-case tracking-normal text-foreground"
			>
				<option value="">None</option>
				{MATERIAL_LANGUAGE_ORDER.map((language) => (
					<option key={language} value={language}>
						{MATERIAL_LANGUAGE_LABEL[language]}
					</option>
				))}
			</select>
		</label>
	);
}

// ---------------------------------------------------------------------------
// The viewer (read-only stored text; no PDF viewer)
// ---------------------------------------------------------------------------

export type MaterialDetail = Material & { segments: MaterialSegment[] };

export function materialAnchorId(anchor: string): string {
	return `material-segment-${anchor}`;
}

export interface MaterialViewerProps {
	detail: MaterialDetail;
	/** The anchor a search hit or a row asked to focus. */
	focusAnchor?: string | null;
	onClose?: () => void;
}

/** Read-only segment text, newest anchors labelled with their page/slide. */
export function MaterialViewer({ detail, focusAnchor = null, onClose }: MaterialViewerProps) {
	return (
		<section data-testid="material-viewer" className="mt-3 border-t border-border/60 pt-3">
			<header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
				<h3 className="min-w-0 truncate font-title text-lg tracking-tight" dir="auto">
					{detail.title}
				</h3>
				<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
					{materialMetaLine(detail)}
				</span>
				{onClose === undefined ? null : (
					<button
						type="button"
						data-testid="material-viewer-close"
						onClick={onClose}
						className="ml-auto font-mono text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground"
					>
						Close
					</button>
				)}
			</header>
			{detail.segments.length === 0 ? (
				<p className="px-1 py-3 text-xs text-muted-foreground/60">
					No parsed text yet — parse this material first.
				</p>
			) : (
				<div className="mt-2 flex flex-col gap-3">
					{detail.segments.map((segment) => (
						<article
							key={segment.id}
							id={materialAnchorId(segment.anchor)}
							data-testid="material-segment"
							data-anchor={segment.anchor}
							data-focused={segment.anchor === focusAnchor}
							className={cn(
								"border-l-2 pl-3",
								segment.anchor === focusAnchor ? "border-foreground/60" : "border-transparent",
							)}
						>
							<p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground/70">
								{segment.label}
							</p>
							<p className="whitespace-pre-wrap font-prose text-sm leading-relaxed text-foreground" dir="auto">
								{segment.text}
							</p>
						</article>
					))}
				</div>
			)}
		</section>
	);
}

// ---------------------------------------------------------------------------
// The presentational tab
// ---------------------------------------------------------------------------

export interface MaterialsPanelProps {
	courseId: string;
	/** The course's language, the upload form's default. */
	courseLanguage?: MaterialLanguage | null;
	materials: readonly Material[];
	/** The material whose detail is open. */
	selectedId?: string | null;
	onSelect?: (id: string) => void;
	onUpload?: (draft: MaterialUploadDraft) => void;
	onDelete?: (id: string) => void;
	onReparse?: (id: string) => void;
	onTeach?: (material: Material) => void;
	busy?: boolean;
	error?: string | null;
}

export function MaterialsPanel({
	courseId,
	courseLanguage = null,
	materials,
	selectedId = null,
	onSelect,
	onUpload,
	onDelete,
	onReparse,
	onTeach,
	busy = false,
	error = null,
}: MaterialsPanelProps) {
	const [kind, setKind] = useState<MaterialKind>("book");
	const [language, setLanguage] = useState<string>(courseLanguage ?? "");
	const [file, setFile] = useState<File | null>(null);
	const [title, setTitle] = useState("");

	// The course language can arrive after the first paint (the course read).
	useEffect(() => {
		setLanguage(courseLanguage ?? "");
	}, [courseLanguage]);

	const submit = (event: React.FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		if (file === null) return;
		onUpload?.({
			file,
			kind,
			language: language === "" ? null : (language as MaterialLanguage),
			title,
		});
		setFile(null);
		setTitle("");
	};

	return (
		<div data-testid="materials-tab" data-course-id={courseId} className="flex flex-col gap-4">
			<form
				data-testid="material-upload"
				onSubmit={submit}
				className="flex flex-wrap items-end gap-2 border-b border-border/60 pb-3"
			>
				<label className="flex min-w-0 flex-1 flex-col gap-1">
					<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
						File
					</span>
					<input
						data-testid="material-file"
						type="file"
						accept=".pdf,.pptx,.docx,.md,.markdown,.txt"
						onChange={(event) => setFile(event.target.files?.[0] ?? null)}
						className="text-xs text-muted-foreground file:mr-2 file:rounded-sm file:border file:border-border/60 file:bg-transparent file:px-2 file:py-1 file:text-[11px] file:text-foreground"
					/>
				</label>
				<label className="flex flex-col gap-1">
					<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
						Kind
					</span>
					<select
						data-testid="material-kind"
						value={kind}
						onChange={(event) => setKind(event.target.value as MaterialKind)}
						className="rounded-sm border border-border/60 bg-transparent px-1.5 py-1 text-xs text-foreground"
					>
						{MATERIAL_KIND_ORDER.map((entry) => (
							<option key={entry} value={entry}>
								{MATERIAL_KIND_LABEL[entry]}
							</option>
						))}
					</select>
				</label>
				<label className="flex flex-col gap-1">
					<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
						Language
					</span>
					<select
						data-testid="material-language"
						value={language}
						onChange={(event) => setLanguage(event.target.value)}
						className="rounded-sm border border-border/60 bg-transparent px-1.5 py-1 text-xs text-foreground"
					>
						<option value="">None</option>
						{MATERIAL_LANGUAGE_ORDER.map((entry) => (
							<option key={entry} value={entry}>
								{MATERIAL_LANGUAGE_LABEL[entry]}
							</option>
						))}
					</select>
				</label>
				<label className="flex min-w-0 flex-1 flex-col gap-1">
					<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
						Title
					</span>
					<input
						data-testid="material-title"
						type="text"
						value={title}
						placeholder="Defaults to the file name"
						onChange={(event) => setTitle(event.target.value)}
						className="lh-input bg-transparent px-2 py-1 text-xs text-foreground"
					/>
				</label>
				<button
					type="submit"
					data-testid="material-upload-submit"
					disabled={busy || file === null}
					className="rounded-sm border border-border/60 px-2 py-1 text-[11px] uppercase tracking-wider text-foreground disabled:opacity-40"
				>
					Upload
				</button>
			</form>

			{error === null ? null : (
				<p data-testid="materials-error" className="text-xs text-destructive">
					{error}
				</p>
			)}

			{materials.length === 0 ? (
				<p data-testid="materials-empty" className="px-1 py-4 text-xs text-muted-foreground/60">
					No material yet — upload the course book or its slides.
				</p>
			) : (
				<ul data-testid="material-list" className="flex flex-col">
					{materials.map((material) => (
						<li
							key={material.id}
							data-testid="material-row"
							data-status={material.status}
							data-kind={material.kind}
							className={cn(
								"flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border/40 py-2",
								material.id === selectedId ? "bg-accent/40" : undefined,
							)}
						>
							<MaterialKindIcon kind={material.kind} />
							<button
								type="button"
								data-testid="material-open"
								onClick={() => onSelect?.(material.id)}
								className="min-w-0 flex-1 truncate text-left font-prose text-sm text-foreground hover:underline"
								dir="auto"
							>
								{material.title}
							</button>
							<span
								data-testid="material-meta"
								className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-muted-foreground"
							>
								{materialMetaLine(material)}
							</span>
							{material.status === "failed" ? (
								<>
									<span
										data-testid="material-parse-error"
										className="w-full font-mono text-[10px] text-destructive"
										dir="auto"
									>
										{material.parseError ?? "parse failed"}
									</span>
									<button
										type="button"
										data-testid="material-reparse"
										onClick={() => onReparse?.(material.id)}
										className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground"
									>
										Parse again
									</button>
								</>
							) : null}
							<button
								type="button"
								data-testid="material-teach"
								disabled={material.textPath === null}
								onClick={() => onTeach?.(material)}
								title={material.textPath === null ? "Parse the material first" : undefined}
								className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground disabled:opacity-40"
							>
								Teach this
							</button>
							<button
								type="button"
								data-testid="material-delete"
								aria-label={`Delete ${material.title}`}
								onClick={() => onDelete?.(material.id)}
								className="text-muted-foreground/70 hover:text-destructive"
							>
								<Trash2Icon className="h-3.5 w-3.5" aria-hidden />
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

// ---------------------------------------------------------------------------
// The connected tab
// ---------------------------------------------------------------------------

export interface MaterialsTabProps {
	courseId: string;
	course: Pick<Course, "code" | "title" | "language">;
	/** The study-plan shelf (segment 25): rendered BELOW the material list,
	 *  inside this tab — the brief's "no new top-level tab". The panel owns
	 *  its own read/upload/edit/confirm; the tab only places it. */
	studyPlan?: ReactNode;
	/** Test seam; production uses the global fetch. */
	fetchImpl?: typeof fetch;
}

/** One course's shelf: read, upload, parse, delete, teach — and, below it,
 *  the study-plan preview (segment 25). */
export function MaterialsTab({ courseId, course, studyPlan, fetchImpl }: MaterialsTabProps) {
	const request = fetchImpl ?? fetch;
	const router = useRouter();
	const [materials, setMaterials] = useState<Material[]>([]);
	const [detail, setDetail] = useState<MaterialDetail | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const refresh = useCallback(async () => {
		try {
			const response = await request(materialListUrl(courseId), { cache: "no-store" });
			if (!response.ok) return;
			setMaterials((await response.json()) as Material[]);
		} catch {
			/* offline: the next waffle-changed refetch is the truth */
		}
	}, [request, courseId]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	useServerEvent("waffle-changed", () => {
		void refresh();
	});

	const upload = useCallback(
		async (draft: MaterialUploadDraft) => {
			setBusy(true);
			setError(null);
			try {
				const response = await request("/api/waffle/materials", {
					method: "POST",
					headers: { "Idempotency-Key": newOutboxKey() },
					body: buildMaterialUploadForm(courseId, draft),
				});
				if (!response.ok) {
					const body = (await response.json().catch(() => ({}))) as { error?: string };
					setError(body.error ?? "Upload failed.");
					return;
				}
				await refresh();
			} catch {
				setError("Upload failed.");
			} finally {
				setBusy(false);
			}
		},
		[request, courseId, refresh],
	);

	const open = useCallback(
		async (id: string) => {
			try {
				const response = await request(materialDetailUrl(id), { cache: "no-store" });
				if (!response.ok) return;
				setDetail((await response.json()) as MaterialDetail);
			} catch {
				/* offline */
			}
		},
		[request],
	);

	const remove = useCallback(
		async (id: string) => {
			const material = materials.find((entry) => entry.id === id);
			if (!window.confirm(`Delete "${material?.title ?? "this material"}"? The file and its search index are removed.`)) {
				return;
			}
			setError(null);
			try {
				const response = await request(materialDetailUrl(id), { method: "DELETE" });
				if (!response.ok) return;
				if (detail?.id === id) setDetail(null);
				await refresh();
			} catch {
				setError("Delete failed.");
			}
		},
		[request, materials, detail, refresh],
	);

	const reparse = useCallback(
		async (id: string) => {
			setError(null);
			try {
				const response = await request(materialParseUrl(id), {
					method: "POST",
					headers: { "Idempotency-Key": newOutboxKey() },
				});
				if (!response.ok) {
					const body = (await response.json().catch(() => ({}))) as { error?: string };
					setError(body.error ?? "Parse failed.");
				}
				await refresh();
				if (detail?.id === id) await open(id);
			} catch {
				setError("Parse failed.");
			}
		},
		[request, refresh, detail, open],
	);

	const teach = useCallback(
		async (material: Material) => {
			if (material.textPath === null) return;
			setError(null);
			try {
				const response = await request("/api/chats", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ title: `Teach: ${material.title}` }),
				});
				if (!response.ok) {
					setError("Could not start the session.");
					return;
				}
				const { id } = (await response.json()) as { id: string };
				router.push(teachThisChatUrl(id, teachThisMessage({ material, course })));
			} catch {
				setError("Could not start the session.");
			}
		},
		[request, router, course],
	);

	return (
		<>
			<MaterialsPanel
				courseId={courseId}
				courseLanguage={course.language ?? null}
				materials={materials}
				selectedId={detail?.id ?? null}
				onSelect={(id) => void open(id)}
				onUpload={(draft) => void upload(draft)}
				onDelete={(id) => void remove(id)}
				onReparse={(id) => void reparse(id)}
				onTeach={(material) => void teach(material)}
				busy={busy}
				error={error}
			/>
			{detail === null ? null : (
				<MaterialViewer detail={detail} onClose={() => setDetail(null)} />
			)}
			{studyPlan}
		</>
	);
}
