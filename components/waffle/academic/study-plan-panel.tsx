"use client";

/**
 * THE STUDY-PLAN PREVIEW (segment 25, task 25.4; addendum L8).
 *
 * "Here is what I read — fix anything wrong, then confirm." The panel sits in
 * the course's Materials tab, below the material shelf: upload a syllabus,
 * read the extracted table (kind · title · date · weight · confidence ·
 * source anchor), edit any row inline, tick the ones that are right, and
 * confirm. Records are created only on confirm.
 *
 * LOW CONFIDENCE IS QUIET, never red: a mono `?` beside the row says "the
 * rules could not read this one — look at it", which is the whole preview
 * contract. A row already confirmed is frozen (the created record is the
 * truth from then on).
 *
 * PRESENTATIONAL FIRST: `StudyPlanPreview` renders rows from props and the
 * pure builders (`buildConfirmPayload`, `confirmResultLine`) are exported, so
 * the pins run without a DOM. `StudyPlanPanel` is the thin connected shell —
 * one list read, one detail read, `waffle-changed` refetch (notify → fetch).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useServerEvent } from "@/components/server-events";
import { newOutboxKey } from "@/lib/outbox";
import { cn } from "@/lib/utils";
import {
	VIEW_TIME_ZONE,
	localDayKey,
	type Material,
	type PlanItem,
	type PlanItemKind,
} from "@/src/core";

// ---------------------------------------------------------------------------
// Vocabulary + pure builders (the testable centre)
// ---------------------------------------------------------------------------

export const PLAN_KIND_ORDER: readonly PlanItemKind[] = ["assessment", "reading", "task"];

export const PLAN_KIND_LABEL: Record<PlanItemKind, string> = {
	assessment: "Assessment",
	reading: "Reading",
	task: "Task",
};

export function planKindLabel(kind: string): string {
	return PLAN_KIND_LABEL[kind as PlanItemKind] ?? kind;
}

/** A stored preview row as the wire and the panel see it. */
export interface StudyPlanItemView extends PlanItem {
	id: string;
	materialId: string;
	createdEntityId: string | null;
	createdAt: string;
	updatedAt: string;
}

/** The upload row plus the counts the shelf shows. */
export interface StudyPlanSummaryView extends Material {
	itemCount: number;
	createdCount: number;
}

export interface StudyPlanDetailView {
	plan: Material;
	items: StudyPlanItemView[];
}

/** What one inline edit may change (the brief's title/date/weight/kind). */
export interface StudyPlanItemEdit {
	title?: string;
	kind?: PlanItemKind;
	dueAt?: string | null;
	weightPct?: number | null;
}

/** The quiet confidence mark: `?` for low, nothing for high. */
export function confidenceMarker(confidence: PlanItem["confidence"]): string {
	return confidence === "low" ? "?" : "";
}

/** "2026-11-20" in the view zone, or "No date". Never a raw ISO timestamp. */
export function planDateLabel(dueAt: string | null, timeZone = VIEW_TIME_ZONE): string {
	return dueAt === null ? "No date" : localDayKey(dueAt, timeZone);
}

export function planSummaryMeta(summary: Pick<StudyPlanSummaryView, "itemCount" | "createdCount">): string {
	const rows = `${summary.itemCount} ${summary.itemCount === 1 ? "row" : "rows"}`;
	return `${rows} · ${summary.createdCount} created`;
}

/** The exact confirm body: only the selected ids, deduped, empty removed. */
export function buildConfirmPayload(selected: readonly string[]): { itemIds: string[] } {
	return { itemIds: [...new Set(selected.filter((id) => id !== ""))] };
}

/** The one-line result after confirm — how many were created. */
export function confirmResultLine(created: number, skipped: number): string {
	const made = created === 1 ? "Created 1 row." : `Created ${created} rows.`;
	if (skipped === 0) return made;
	const already = skipped === 1 ? "1 was already created" : `${skipped} were already created`;
	return `${made} ${already}.`;
}

/** The upload body `POST /api/waffle/academic/study-plan` expects. */
export function buildStudyPlanUploadForm(courseId: string, file: File, title: string): FormData {
	const form = new FormData();
	form.append("courseId", courseId);
	const trimmed = title.trim();
	if (trimmed !== "") form.append("title", trimmed);
	form.append("file", file);
	return form;
}

export function studyPlanListUrl(courseId: string): string {
	return `/api/waffle/academic/study-plan?courseId=${encodeURIComponent(courseId)}`;
}

export function studyPlanDetailUrl(id: string): string {
	return `/api/waffle/academic/study-plan/${encodeURIComponent(id)}`;
}

export function studyPlanConfirmUrl(id: string): string {
	return `${studyPlanDetailUrl(id)}/confirm`;
}

// ---------------------------------------------------------------------------
// The presentational preview
// ---------------------------------------------------------------------------

export interface StudyPlanPreviewProps {
	planTitle: string;
	items: readonly StudyPlanItemView[];
	selected: readonly string[];
	onToggle: (id: string, checked: boolean) => void;
	onEdit: (id: string, patch: StudyPlanItemEdit) => void;
	onConfirm: () => void;
	onDelete?: () => void;
	busy?: boolean;
	error?: string | null;
	result?: string | null;
	timeZone?: string;
}

function weightText(weightPct: number | null): string {
	return weightPct === null ? "" : String(weightPct);
}

export function StudyPlanPreview({
	planTitle,
	items,
	selected,
	onToggle,
	onEdit,
	onConfirm,
	onDelete,
	busy = false,
	error = null,
	result = null,
	timeZone = VIEW_TIME_ZONE,
}: StudyPlanPreviewProps) {
	const selectable = items.filter((item) => item.createdEntityId === null);
	const selectedCount = selectable.filter((item) => selected.includes(item.id)).length;

	return (
		<section data-testid="study-plan-preview" className="mt-5 border-t border-border/60 pt-4">
			<header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
				<h3 className="min-w-0 truncate font-title text-lg tracking-tight" dir="auto">
					{planTitle}
				</h3>
				<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
					{selectedCount} selected
				</span>
				{onDelete === undefined ? null : (
					<button
						type="button"
						data-testid="study-plan-delete"
						onClick={onDelete}
						className="ml-auto font-mono text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground"
					>
						Remove upload
					</button>
				)}
			</header>

			<p data-testid="study-plan-copy" className="mt-1 text-xs text-muted-foreground" dir="auto">
				Here is what I read — fix anything wrong, then confirm.
			</p>

			{error === null ? null : (
				<p data-testid="study-plan-error" className="mt-2 text-xs text-muted-foreground">
					{error}
				</p>
			)}

			{items.length === 0 ? (
				<p data-testid="study-plan-empty" className="px-1 py-4 text-xs text-muted-foreground/60">
					Nothing readable yet — check the file, or re-upload it.
				</p>
			) : (
				<ul data-testid="study-plan-rows" className="mt-2 flex flex-col">
					{items.map((item) => {
						const created = item.createdEntityId !== null;
						const marker = confidenceMarker(item.confidence);
						return (
							<li
								key={item.id}
								data-testid="study-plan-row"
								data-kind={item.kind}
								data-confidence={item.confidence}
								data-created={created}
								className={cn(
									"flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/40 py-2",
									created ? "opacity-60" : undefined,
								)}
							>
								<input
									type="checkbox"
									data-testid="study-plan-select"
									aria-label={`Confirm ${item.title}`}
									checked={selected.includes(item.id)}
									disabled={created || busy}
									onChange={(event) => onToggle(item.id, event.target.checked)}
									className="h-3.5 w-3.5 shrink-0 accent-foreground"
								/>
								<select
									data-testid="study-plan-kind"
									aria-label={`Kind of ${item.title}`}
									value={item.kind}
									disabled={created || busy}
									onChange={(event) =>
										onEdit(item.id, { kind: event.target.value as PlanItemKind })
									}
									className="shrink-0 rounded-sm border border-border/60 bg-transparent px-1 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground"
								>
									{PLAN_KIND_ORDER.map((kind) => (
										<option key={kind} value={kind}>
											{PLAN_KIND_LABEL[kind]}
										</option>
									))}
								</select>
								<input
									type="text"
									data-testid="study-plan-title"
									aria-label="Title"
									defaultValue={item.title}
									disabled={created || busy}
									onBlur={(event) => {
										const next = event.target.value.trim();
										if (next !== "" && next !== item.title) onEdit(item.id, { title: next });
									}}
									dir="auto"
									className="min-w-0 flex-1 border-b border-transparent bg-transparent font-prose text-sm text-foreground focus:border-border/60"
								/>
								<input
									type="date"
									data-testid="study-plan-due"
									aria-label="Due date"
									defaultValue={item.dueAt === null ? "" : localDayKey(item.dueAt, timeZone)}
									disabled={created || busy}
									onBlur={(event) => {
										const next = event.target.value === "" ? null : event.target.value;
										if (next !== (item.dueAt === null ? null : localDayKey(item.dueAt, timeZone))) {
											onEdit(item.id, { dueAt: next });
										}
									}}
									className="shrink-0 rounded-sm border border-border/60 bg-transparent px-1 py-0.5 font-mono text-[11px] text-muted-foreground"
								/>
								<label className="flex shrink-0 items-center gap-1">
									<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground/70">
										wt
									</span>
									<input
										type="number"
										data-testid="study-plan-weight"
										aria-label="Weight percent"
										defaultValue={weightText(item.weightPct)}
										disabled={created || busy}
										min={0}
										max={100}
										onBlur={(event) => {
											const raw = event.target.value.trim();
											const next = raw === "" ? null : Number(raw);
											if (next !== item.weightPct) onEdit(item.id, { weightPct: next });
										}}
										className="w-12 rounded-sm border border-border/60 bg-transparent px-1 py-0.5 text-right font-mono text-[11px] text-muted-foreground"
									/>
								</label>
								{marker === "" ? null : (
									<span
										data-testid="confidence-marker"
										title="Low confidence — check this row"
										aria-label="Low confidence"
										className="shrink-0 font-mono text-[11px] text-muted-foreground/70"
									>
										{marker}
									</span>
								)}
								<span
									data-testid="study-plan-anchor"
									className="shrink-0 font-mono text-[10px] text-muted-foreground/50"
								>
									{item.sourceAnchor}
								</span>
								{created ? (
									<span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-muted-foreground/70">
										created
									</span>
								) : null}
							</li>
						);
					})}
				</ul>
			)}

			<div className="mt-3 flex flex-wrap items-center gap-3">
				<button
					type="button"
					data-testid="study-plan-confirm"
					disabled={busy || selectedCount === 0}
					onClick={onConfirm}
					className="rounded-sm border border-border/60 px-2 py-1 text-[11px] uppercase tracking-wider text-foreground disabled:opacity-40"
				>
					Confirm selected
				</button>
				{result === null ? null : (
					<p data-testid="study-plan-result" className="font-mono text-[11px] text-muted-foreground">
						{result}
					</p>
				)}
			</div>
		</section>
	);
}

// ---------------------------------------------------------------------------
// The connected panel
// ---------------------------------------------------------------------------

export interface StudyPlanPanelProps {
	courseId: string;
	/** Test seam; production uses the global fetch. */
	fetchImpl?: typeof fetch;
}

async function readError(response: Response, fallback: string): Promise<string> {
	try {
		const body = (await response.json()) as { error?: unknown };
		return typeof body.error === "string" ? body.error : fallback;
	} catch {
		return fallback;
	}
}

/** One course's study-plan shelf: upload, preview, edit, confirm, remove. */
export function StudyPlanPanel({ courseId, fetchImpl }: StudyPlanPanelProps) {
	const request = fetchImpl ?? fetch;
	const [plans, setPlans] = useState<StudyPlanSummaryView[]>([]);
	const [detail, setDetail] = useState<StudyPlanDetailView | null>(null);
	const [selected, setSelected] = useState<string[]>([]);
	const [file, setFile] = useState<File | null>(null);
	const [title, setTitle] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [result, setResult] = useState<string | null>(null);

	const refreshPlans = useCallback(async () => {
		try {
			const response = await request(studyPlanListUrl(courseId), { cache: "no-store" });
			if (!response.ok) return;
			setPlans((await response.json()) as StudyPlanSummaryView[]);
		} catch {
			/* offline: the next waffle-changed refetch is the truth */
		}
	}, [request, courseId]);

	const openPlan = useCallback(
		async (id: string) => {
			try {
				const response = await request(studyPlanDetailUrl(id), { cache: "no-store" });
				if (!response.ok) return;
				const body = (await response.json()) as StudyPlanDetailView;
				setDetail(body);
				setSelected(body.items.filter((item) => item.createdEntityId === null).map((item) => item.id));
				setResult(null);
				setError(null);
			} catch {
				/* offline */
			}
		},
		[request],
	);

	useEffect(() => {
		void refreshPlans();
	}, [refreshPlans]);

	useServerEvent("waffle-changed", () => {
		void refreshPlans();
	});

	const upload = useCallback(async () => {
		if (file === null) return;
		setBusy(true);
		setError(null);
		setResult(null);
		try {
			const response = await request("/api/waffle/academic/study-plan", {
				method: "POST",
				headers: { "Idempotency-Key": newOutboxKey() },
				body: buildStudyPlanUploadForm(courseId, file, title),
			});
			if (!response.ok) {
				setError(await readError(response, "Upload failed."));
				return;
			}
			const body = (await response.json()) as StudyPlanDetailView;
			setDetail(body);
			setSelected(body.items.filter((item) => item.createdEntityId === null).map((item) => item.id));
			setFile(null);
			setTitle("");
			await refreshPlans();
		} catch {
			setError("Upload failed.");
		} finally {
			setBusy(false);
		}
	}, [request, courseId, file, title, refreshPlans]);

	const edit = useCallback(
		async (id: string, patch: StudyPlanItemEdit) => {
			if (detail === null) return;
			setError(null);
			try {
				const response = await request(studyPlanDetailUrl(detail.plan.id), {
					method: "PATCH",
					headers: {
						"content-type": "application/json",
						"Idempotency-Key": newOutboxKey(),
					},
					body: JSON.stringify({ itemId: id, ...patch }),
				});
				if (!response.ok) {
					setError(await readError(response, "Could not save that edit."));
					return;
				}
				const updated = (await response.json()) as StudyPlanItemView;
				setDetail((current) =>
					current === null
						? current
						: {
								...current,
								items: current.items.map((item) => (item.id === updated.id ? updated : item)),
							},
				);
			} catch {
				setError("Could not save that edit.");
			}
		},
		[request, detail],
	);

	const confirm = useCallback(async () => {
		if (detail === null) return;
		setBusy(true);
		setError(null);
		setResult(null);
		try {
			const response = await request(studyPlanConfirmUrl(detail.plan.id), {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"Idempotency-Key": newOutboxKey(),
				},
				body: JSON.stringify(buildConfirmPayload(selected)),
			});
			if (!response.ok) {
				setError(await readError(response, "Confirm failed."));
				return;
			}
			const body = (await response.json()) as {
				created: number;
				skipped: number;
				items: StudyPlanItemView[];
			};
			setDetail((current) => (current === null ? current : { ...current, items: body.items }));
			setSelected(body.items.filter((item) => item.createdEntityId === null).map((item) => item.id));
			setResult(confirmResultLine(body.created, body.skipped));
			await refreshPlans();
		} catch {
			setError("Confirm failed.");
		} finally {
			setBusy(false);
		}
	}, [request, detail, selected, refreshPlans]);

	const remove = useCallback(async () => {
		if (detail === null) return;
		if (
			!window.confirm(
				"Remove this upload? The records you already confirmed stay in the course.",
			)
		) {
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const response = await request(studyPlanDetailUrl(detail.plan.id), { method: "DELETE" });
			if (!response.ok) {
				setError(await readError(response, "Delete failed."));
				return;
			}
			setDetail(null);
			setSelected([]);
			setResult(null);
			await refreshPlans();
		} catch {
			setError("Delete failed.");
		} finally {
			setBusy(false);
		}
	}, [request, detail, refreshPlans]);

	const currentPlanId = detail?.plan.id ?? null;
	const planList = useMemo(
		() =>
			plans.map((plan) => (
				<li
					key={plan.id}
					data-testid="study-plan-upload-row"
					className={cn(
						"flex flex-wrap items-baseline gap-x-3 border-b border-border/40 py-1.5",
						plan.id === currentPlanId ? "bg-accent/40" : undefined,
					)}
				>
					<button
						type="button"
						data-testid="study-plan-open"
						onClick={() => void openPlan(plan.id)}
						className="min-w-0 flex-1 truncate text-left font-prose text-sm text-foreground hover:underline"
						dir="auto"
					>
						{plan.title}
					</button>
					<span
						data-testid="study-plan-upload-meta"
						className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-muted-foreground"
					>
						{planSummaryMeta(plan)}
					</span>
				</li>
			)),
		[plans, currentPlanId, openPlan],
	);

	return (
		<div data-testid="study-plan-panel" data-course-id={courseId} className="mt-6">
			{/* The panel sits under the course's Materials tab with no tab of its
			    own; this line says where it is (and what it does) on arrival. */}
			<p className="text-xs text-muted-foreground/70">
				Syllabus → a dated study plan: upload the file, confirm the items.
			</p>

			<form
				data-testid="study-plan-upload"
				className="mt-2 flex flex-wrap items-end gap-2 border-b border-border/60 pb-3"
				onSubmit={(event) => {
					event.preventDefault();
					void upload();
				}}
			>
				<label className="flex min-w-0 flex-1 flex-col gap-1">
					<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
						Syllabus file
					</span>
					<input
						data-testid="study-plan-file"
						type="file"
						accept=".pdf,.pptx,.docx,.md,.markdown,.txt"
						onChange={(event) => setFile(event.target.files?.[0] ?? null)}
						className="text-xs text-muted-foreground file:mr-2 file:rounded-sm file:border file:border-border/60 file:bg-transparent file:px-2 file:py-1 file:text-[11px] file:text-foreground"
					/>
				</label>
				<label className="flex min-w-0 flex-1 flex-col gap-1">
					<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
						Title
					</span>
					<input
						data-testid="study-plan-upload-title"
						type="text"
						value={title}
						placeholder="Defaults to the file name"
						onChange={(event) => setTitle(event.target.value)}
						className="lh-input bg-transparent px-2 py-1 text-xs text-foreground"
					/>
				</label>
				<button
					type="submit"
					data-testid="study-plan-upload-submit"
					disabled={busy || file === null}
					className="rounded-sm border border-border/60 px-2 py-1 text-[11px] uppercase tracking-wider text-foreground disabled:opacity-40"
				>
					Upload study plan
				</button>
			</form>

			{error === null ? null : (
				<p data-testid="study-plan-panel-error" className="mt-2 text-xs text-muted-foreground">
					{error}
				</p>
			)}

			{plans.length === 0 ? (
				<p data-testid="study-plan-uploads-empty" className="px-1 py-3 text-xs text-muted-foreground/60">
					No study plan uploaded yet.
				</p>
			) : (
				<ul data-testid="study-plan-uploads" className="mt-1 flex flex-col">
					{planList}
				</ul>
			)}

			{detail === null ? null : (
				<StudyPlanPreview
					planTitle={detail.plan.title}
					items={detail.items}
					selected={selected}
					onToggle={(id, checked) =>
						setSelected((current) =>
							checked ? [...new Set([...current, id])] : current.filter((entry) => entry !== id),
						)
					}
					onEdit={(id, patch) => void edit(id, patch)}
					onConfirm={() => void confirm()}
					onDelete={() => void remove()}
					busy={busy}
					result={result}
				/>
			)}
		</div>
	);
}
