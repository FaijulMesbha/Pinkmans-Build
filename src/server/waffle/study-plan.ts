/**
 * STUDY-PLAN IMPORT — the store (segment 25, language addendum L8).
 *
 * A study plan is an UPLOAD plus a PREVIEW. The upload is a `materials` row
 * with `kind = 'study_plan'` (segment 23), parsed by the one parser; the
 * preview is one `study_plan_items` row per line the rule-based extractor
 * (`src/core/waffle/study-plan.ts`) read. Nothing is created on upload: the
 * owner edits the preview, then confirms.
 *
 * CONFIRM IS THE ONLY WRITE THAT CREATES RECORDS, and it creates them through
 * segment 13/09's own stores (`createAssessment`, `createReading`,
 * `createTask`) — this module never re-implements their SQL, their linkage or
 * their events. Each item is its own transaction (a store call), exactly as
 * the brief asks, and the item's `created_entity_id` is stamped immediately
 * after, so confirming twice skips what already exists instead of
 * duplicating it. A deterministic per-item Idempotency-Key is the belt to
 * that suspenders: a crash between the entity and the stamp replays the same
 * entity when the same device retries.
 *
 * DELETE means "remove the upload": the material, its segments and its
 * unconfirmed preview go; the assessments/readings/tasks already created stay
 * (the plan is a source, not an owner).
 */

import { emit } from "../../core/events.ts";
import { newId } from "../../core/waffle/ids.ts";
import { parseInstant } from "../../core/waffle/recurrence.ts";
import {
	extractPlan,
	PLAN_ASSESSMENT_KINDS,
	PLAN_ITEM_KINDS,
	type PlanAssessmentKind,
	type PlanConfidence,
	type PlanItem,
	type PlanItemKind,
} from "../../core/waffle/study-plan.ts";
import type { Material } from "../../core/waffle/types.ts";
import { createAssessment, createReading, getCourse, getTerm } from "./academic.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import { WAFFLE_TIME_ZONE, WaffleNotFoundError, WaffleValidationError } from "./entries.ts";
import { applyIdempotent, requestFingerprint } from "./idempotency.ts";
import {
	createMaterial,
	deleteMaterial,
	getMaterial,
	listMaterialSegments,
	listMaterials,
	parseMaterial,
	type MaterialWriteOptions,
} from "./materials.ts";
import { createTask } from "./tasks.ts";

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** A stored preview row: the extracted fields plus its identity and the
 *  entity the owner confirmed it into (`null` until confirm). */
export interface StudyPlanItem extends PlanItem {
	id: string;
	materialId: string;
	createdEntityId: string | null;
	createdAt: string;
	updatedAt: string;
}

/** The upload row plus the counts the shelf shows. */
export interface StudyPlanSummary extends Material {
	itemCount: number;
	createdCount: number;
}

/** One upload and every preview row it produced. */
export interface StudyPlanDetail {
	plan: Material;
	items: StudyPlanItem[];
}

export interface ConfirmStudyPlanResult {
	created: number;
	skipped: number;
	items: StudyPlanItem[];
}

/** The editable columns of the preview (the brief's title/date/weight/kind,
 *  plus the fields the extractor fills). */
export interface StudyPlanItemPatch {
	kind?: PlanItemKind;
	title?: string;
	dueAt?: string | null;
	week?: number | null;
	weightPct?: number | null;
	maxScore?: number | null;
	assessmentKind?: PlanAssessmentKind | null;
	confidence?: PlanConfidence;
}

export interface CreateStudyPlanInput {
	courseId: string;
	title: string;
	filename?: string | null;
	mime?: string | null;
	bytes: Uint8Array;
	totalBytes?: number;
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

interface StudyPlanItemRow {
	id: string;
	material_id: string;
	kind: string;
	title: string;
	due_at: string | null;
	week: number | null;
	weight_pct: number | null;
	max_score: number | null;
	assessment_kind: string | null;
	source_anchor: string | null;
	confidence: string;
	created_entity_id: string | null;
	created_at: string;
	updated_at: string;
}

const ITEM_COLUMNS =
	"id, material_id, kind, title, due_at, week, weight_pct, max_score, assessment_kind, source_anchor, confidence, created_entity_id, created_at, updated_at";

function toItem(row: StudyPlanItemRow): StudyPlanItem {
	return {
		id: row.id,
		materialId: row.material_id,
		kind: itemKind(row.kind),
		title: row.title,
		dueAt: row.due_at,
		week: row.week,
		weightPct: row.weight_pct,
		maxScore: row.max_score,
		assessmentKind: assessmentKindOrNull(row.assessment_kind),
		sourceAnchor: row.source_anchor ?? "",
		confidence: row.confidence === "high" ? "high" : "low",
		createdEntityId: row.created_entity_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function itemKind(value: string): PlanItemKind {
	if (PLAN_ITEM_KINDS.includes(value as PlanItemKind)) return value as PlanItemKind;
	throw new WaffleValidationError(`kind must be ${PLAN_ITEM_KINDS.join(", ")}`);
}

function assessmentKindOrNull(value: string | null): PlanAssessmentKind | null {
	if (value === null) return null;
	return PLAN_ASSESSMENT_KINDS.includes(value as PlanAssessmentKind)
		? (value as PlanAssessmentKind)
		: null;
}

function requireText(value: string, field: string): string {
	const text = value.trim();
	if (text === "") throw new WaffleValidationError(`${field} must not be empty`);
	return text;
}

function optionalWeight(value: number | null | undefined): number | null | undefined {
	if (value === undefined || value === null) return value;
	if (!Number.isFinite(value) || value < 0 || value > 100) {
		throw new WaffleValidationError("weightPct must be a number between 0 and 100");
	}
	return value;
}

function optionalMaxScore(value: number | null | undefined): number | null | undefined {
	if (value === undefined || value === null) return value;
	if (!Number.isFinite(value) || value <= 0) {
		throw new WaffleValidationError("maxScore must be a positive number");
	}
	return value;
}

function optionalWeek(value: number | null | undefined): number | null | undefined {
	if (value === undefined || value === null) return value;
	if (!Number.isInteger(value) || value < 1 || value > 52) {
		throw new WaffleValidationError("week must be an integer between 1 and 52");
	}
	return value;
}

/** A preview date is a local calendar date or a full ISO instant; it is
 *  stored as ISO UTC at local midnight (the repo's all-day law). */
function optionalInstant(value: string | null | undefined): string | null | undefined {
	if (value === undefined || value === null) return value;
	if (value.trim() === "") return null;
	try {
		return parseInstant(value.trim(), WAFFLE_TIME_ZONE).toISOString();
	} catch {
		throw new WaffleValidationError("dueAt must be a YYYY-MM-DD date or an ISO instant");
	}
}

function runWrite<T>(opts: MaterialWriteOptions, fingerprint: string, fn: () => T): T {
	const key = opts.idempotencyKey;
	return key === undefined || key === ""
		? withTx(waffleDb(), fn)
		: applyIdempotent(key, opts.deviceId ?? null, fn, fingerprint);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Every preview row of one upload, in extraction order. */
export function listStudyPlanItems(materialId: string): StudyPlanItem[] {
	const rows = waffleDb()
		.prepare(`SELECT ${ITEM_COLUMNS} FROM study_plan_items WHERE material_id = ? ORDER BY id`)
		.all(materialId) as unknown as StudyPlanItemRow[];
	return rows.map(toItem);
}

/** The uploads for one course (all courses when omitted), newest first. */
export function listStudyPlans(courseId?: string | null): StudyPlanSummary[] {
	const plans = listMaterials(courseId).filter((material) => material.kind === "study_plan");
	if (plans.length === 0) return [];
	const counts = waffleDb()
		.prepare(
			`SELECT material_id,
			        COUNT(*) AS item_count,
			        SUM(CASE WHEN created_entity_id IS NOT NULL THEN 1 ELSE 0 END) AS created_count
			   FROM study_plan_items GROUP BY material_id`,
		)
		.all() as unknown as { material_id: string; item_count: number; created_count: number }[];
	const byMaterial = new Map(counts.map((row) => [row.material_id, row]));
	return plans.map((plan) => {
		const count = byMaterial.get(plan.id);
		return {
			...plan,
			itemCount: count?.item_count ?? 0,
			createdCount: count?.created_count ?? 0,
		};
	});
}

/** One upload plus its editable preview, or null when the id is not a plan. */
export function getStudyPlan(id: string): StudyPlanDetail | null {
	const plan = getMaterial(id);
	if (plan === null || plan.kind !== "study_plan") return null;
	return { plan, items: listStudyPlanItems(id) };
}

function requireStudyPlan(id: string): Material {
	const plan = getMaterial(id);
	if (plan === null || plan.kind !== "study_plan") {
		throw new WaffleNotFoundError("study plan");
	}
	return plan;
}

function requireItem(planId: string, itemId: string): StudyPlanItem {
	const row = waffleDb()
		.prepare(`SELECT ${ITEM_COLUMNS} FROM study_plan_items WHERE id = ? AND material_id = ?`)
		.get(itemId, planId) as unknown as StudyPlanItemRow | undefined;
	if (row === undefined) throw new WaffleNotFoundError("study plan item");
	return toItem(row);
}

/**
 * The reference date `Week N` and yearless dates resolve against: the
 * course term's start when the term has one, else the clock (the design's
 * "resolved against the course term's start date if available").
 */
export function studyPlanReferenceDate(courseId: string | null, now: Date): Date {
	if (courseId === null) return now;
	const course = getCourse(courseId);
	if (course === null || course.termId === null) return now;
	const term = getTerm(course.termId);
	if (term === null || term.startDate === null) return now;
	try {
		return parseInstant(term.startDate, WAFFLE_TIME_ZONE);
	} catch {
		return now;
	}
}

// ---------------------------------------------------------------------------
// Upload + extract (no records are created here)
// ---------------------------------------------------------------------------

function insertPlanItems(materialId: string, items: readonly PlanItem[], now: Date): StudyPlanItem[] {
	const at = now.toISOString();
	let changed = false;
	const saved = withTx(waffleDb(), () => {
		const insert = waffleDb().prepare(
			`INSERT INTO study_plan_items (${ITEM_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		items.forEach((item, index) => {
			insert.run(
				newId(now.getTime() + index),
				materialId,
				item.kind,
				item.title,
				item.dueAt,
				item.week,
				item.weightPct,
				item.maxScore,
				item.assessmentKind,
				item.sourceAnchor,
				item.confidence,
				null,
				at,
				at,
			);
		});
		writeActivity({
			now,
			kind: "study_plan.extracted",
			entityType: "study_plan",
			entityId: materialId,
			payload: { items: items.length },
		});
		changed = true;
		return listStudyPlanItems(materialId);
	});
	if (changed) emit("waffle-changed", {});
	return saved;
}

/**
 * Store a syllabus upload, parse it with the ONE parser, extract the preview
 * and persist it UNCONFIRMED. A replay of the idempotency key returns the
 * first upload's preview and writes nothing twice.
 */
export async function createStudyPlan(
	input: CreateStudyPlanInput,
	opts: MaterialWriteOptions = {},
): Promise<StudyPlanDetail> {
	if (getCourse(input.courseId) === null) throw new WaffleNotFoundError("course");
	const material = createMaterial(
		{
			courseId: input.courseId,
			kind: "study_plan",
			title: input.title,
			filename: input.filename ?? null,
			mime: input.mime ?? null,
			bytes: input.bytes,
			...(input.totalBytes === undefined ? {} : { totalBytes: input.totalBytes }),
		},
		opts,
	);
	const existing = listStudyPlanItems(material.id);
	if (existing.length > 0) return { plan: material, items: existing };

	const now = opts.now ?? new Date();
	const parsed = await parseMaterial(material.id, { now });
	const plan = parsed.material;
	if (plan.status !== "parsed") return { plan, items: [] };

	const segments = listMaterialSegments(plan.id).map((segment) => ({
		anchor: segment.anchor,
		label: segment.label,
		text: segment.text,
	}));
	const extracted = extractPlan(segments, {
		now: studyPlanReferenceDate(plan.courseId, now),
		timeZone: WAFFLE_TIME_ZONE,
	});
	return { plan, items: extracted.length === 0 ? [] : insertPlanItems(plan.id, extracted, now) };
}

// ---------------------------------------------------------------------------
// Edit one preview row
// ---------------------------------------------------------------------------

/** Edit a preview row before confirmation. A row that was already confirmed
 *  is frozen: the created record is the truth from then on. */
export function updateStudyPlanItem(
	planId: string,
	itemId: string,
	patch: StudyPlanItemPatch,
	opts: MaterialWriteOptions = {},
): StudyPlanItem {
	const now = opts.now ?? new Date();
	const at = now.toISOString();
	let changed = false;
	const updated = runWrite(
		opts,
		requestFingerprint({ planId, itemId, patch }),
		() => {
			requireStudyPlan(planId);
			const current = requireItem(planId, itemId);
			if (current.createdEntityId !== null) {
				throw new WaffleValidationError(
					"this preview row was already confirmed and can no longer be edited",
				);
			}

			const kind = patch.kind ?? current.kind;
			if (!PLAN_ITEM_KINDS.includes(kind)) {
				throw new WaffleValidationError(`kind must be ${PLAN_ITEM_KINDS.join(", ")}`);
			}
			const title = patch.title === undefined ? current.title : requireText(patch.title, "title");
			const dueAt =
				patch.dueAt === undefined ? current.dueAt : (optionalInstant(patch.dueAt) ?? null);
			const week = patch.week === undefined ? current.week : (optionalWeek(patch.week) ?? null);
			const weightPct =
				patch.weightPct === undefined
					? current.weightPct
					: (optionalWeight(patch.weightPct) ?? null);
			const maxScore =
				patch.maxScore === undefined
					? current.maxScore
					: (optionalMaxScore(patch.maxScore) ?? null);
			let assessmentKind =
				patch.assessmentKind === undefined
					? current.assessmentKind
					: patch.assessmentKind;
			if (assessmentKind !== null && !PLAN_ASSESSMENT_KINDS.includes(assessmentKind)) {
				throw new WaffleValidationError(
					`assessmentKind must be ${PLAN_ASSESSMENT_KINDS.join(", ")} or null`,
				);
			}
			if (kind !== "assessment") assessmentKind = null;
			const confidence = patch.confidence ?? current.confidence;

			waffleDb()
				.prepare(
					`UPDATE study_plan_items
					    SET kind = ?, title = ?, due_at = ?, week = ?, weight_pct = ?, max_score = ?,
					        assessment_kind = ?, confidence = ?, updated_at = ?
					  WHERE id = ? AND material_id = ?`,
				)
				.run(
					kind,
					title,
					dueAt,
					week,
					weightPct,
					maxScore,
					assessmentKind,
					confidence,
					at,
					itemId,
					planId,
				);
			writeActivity({
				now,
				kind: "study_plan.edited",
				entityType: "study_plan",
				entityId: itemId,
				payload: { planId, fields: Object.keys(patch) },
			});
			changed = true;
			return requireItem(planId, itemId);
		},
	);
	if (changed) emit("waffle-changed", {});
	return updated;
}

// ---------------------------------------------------------------------------
// Confirm
// ---------------------------------------------------------------------------

/** Stamp the entity a preview row was confirmed into. Its own tiny write so a
 *  crash before the batch notification cannot make the row forget. */
function stampCreatedEntity(itemId: string, entityId: string, now: Date): void {
	waffleDb()
		.prepare("UPDATE study_plan_items SET created_entity_id = ?, updated_at = ? WHERE id = ?")
		.run(entityId, now.toISOString(), itemId);
}

function createEntityForItem(
	plan: Material,
	item: StudyPlanItem,
	now: Date,
	deviceId: string | undefined,
): string {
	const courseId = plan.courseId;
	if (courseId === null) throw new WaffleValidationError("study plan has no course");
	const idempotencyKey = `study-plan-item:${item.id}`;
	const device = deviceId === undefined ? {} : { deviceId };

	if (item.kind === "assessment") {
		return createAssessment({
			courseId,
			title: item.title,
			kind: item.assessmentKind ?? "other",
			dueAt: item.dueAt,
			weightPct: item.weightPct,
			maxScore: item.maxScore,
			notes: `From study plan "${plan.title}" (${item.sourceAnchor})`,
			idempotencyKey,
			now,
			...device,
		}).id;
	}
	if (item.kind === "reading") {
		return createReading({
			courseId,
			title: item.title,
			source: plan.title,
			dueAt: item.dueAt,
			idempotencyKey,
			now,
			...device,
		}).id;
	}
	return createTask({
		title: item.title,
		notes: `From study plan "${plan.title}" (${item.sourceAnchor})`,
		dueAt: item.dueAt,
		idempotencyKey,
		now,
		...device,
	}).id;
}

/**
 * Create the selected preview rows as real records. A row already carrying
 * `created_entity_id` is SKIPPED (the re-confirm failure mode): confirming
 * twice never creates anything twice. One `waffle-changed` closes the batch;
 * the creating stores emit their own per-entity events too.
 */
export function confirmStudyPlan(
	planId: string,
	itemIds: readonly string[],
	opts: { deviceId?: string; now?: Date } = {},
): ConfirmStudyPlanResult {
	const plan = requireStudyPlan(planId);
	const now = opts.now ?? new Date();
	const selected = [...new Set(itemIds)];
	if (selected.length === 0) {
		throw new WaffleValidationError("itemIds must select at least one preview row");
	}

	// Validate the whole selection up front: a typo must not half-confirm.
	const items = selected.map((id) => requireItem(planId, id));

	let created = 0;
	let skipped = 0;
	for (const item of items) {
		if (item.createdEntityId !== null) {
			skipped += 1;
			continue;
		}
		const entityId = createEntityForItem(plan, item, now, opts.deviceId);
		stampCreatedEntity(item.id, entityId, now);
		created += 1;
	}

	if (created > 0) {
		withTx(waffleDb(), () => {
			writeActivity({
				now,
				kind: "study_plan.confirmed",
				entityType: "study_plan",
				entityId: planId,
				payload: { created, skipped },
			});
		});
		emit("waffle-changed", {});
	}

	return { created, skipped, items: listStudyPlanItems(planId) };
}

// ---------------------------------------------------------------------------
// Delete the upload
// ---------------------------------------------------------------------------

/**
 * Remove one upload: its preview rows, its parsed segments, the stored file
 * and the material row. Records already created on confirm are NOT touched
 * (the plan is a source, not an owner).
 */
export function deleteStudyPlan(id: string, opts: MaterialWriteOptions = {}): void {
	requireStudyPlan(id);
	const now = opts.now ?? new Date();
	const removed = listStudyPlanItems(id).length;
	withTx(waffleDb(), () => {
		waffleDb().prepare("DELETE FROM study_plan_items WHERE material_id = ?").run(id);
		writeActivity({
			now,
			kind: "study_plan.deleted",
			entityType: "study_plan",
			entityId: id,
			payload: { items: removed },
		});
	});
	// The material row, segments, index rows and directory go through the
	// owning store; its own event is the one that reaches the shelf.
	deleteMaterial(id, { now });
}
