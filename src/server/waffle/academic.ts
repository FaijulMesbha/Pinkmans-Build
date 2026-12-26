/**
 * ACADEMIC DOMAIN — terms, courses, timetable, assessments, readings,
 * lectures (segment 13, design §7.2 `academic`, §8.6).
 *
 * One module owns every SQL statement over the seven academic tables;
 * routes compose these functions and never contain SQL, exactly like the
 * task store. Two rules shape the whole file:
 *
 * COURSES ARE NEVER DESTROYED. "Deleting" a course stamps `archived_at`:
 * it disappears from lists and the timetable (`courseBlocks` returns
 * nothing for an archived course, so segment 12's mapping stops proposing
 * events) while its tasks, readings, lectures and assessments keep their
 * rows. A delete that would take assessment-linked tasks with it is
 * refused unless the caller passes `cascade`, and even then the tasks are
 * ARCHIVED, never removed.
 *
 * THE ASSESSMENT ↔ TASK LINKAGE lives in ONE helper (`createLinkedTask`,
 * `updateLinkedTask`, `reconcileLinks`), never in a route: an assessment
 * with a due date owns exactly one task whose title is `<CODE> — <title>`
 * and whose due/deadline mirror the assessment, so Today renders the task
 * and the assessment is never a second row. Segment 09 owns the task
 * store, so:
 *
 *   - assessment → task writes (create, date/deadline/title edits, cascade
 *     delete) happen inside the same transaction as the assessment row;
 *   - task → assessment writes (a task completed/uncompleted through the
 *     task routes, a due date moved from the task drawer, the task
 *     deleted, or a reading/lecture's entry deleted) are reconciled by
 *     `reconcileLinks`: the store subscribes to `waffle-changed` — one
 *     synchronous post-commit pass — and every academic READ reconciles
 *     too, so no observer can see the two rows disagree. This is recorded
 *     as a wave deviation because the in-transaction half cannot live in
 *     a file this segment does not own.
 *
 * Every mutation writes one `activity` row and emits exactly one
 * `waffle-changed`; writes accept an optional `idempotencyKey` (routes
 * require it on POST) and a replay writes nothing.
 */

import { emit, subscribe } from "../../core/events.ts";
import { isHexColor } from "../../core/settings.ts";
import { computeGrade, type GradeResult } from "../../core/waffle/grade.ts";
import { newId, orderKey } from "../../core/waffle/ids.ts";
import { parseInstant } from "../../core/waffle/recurrence.ts";
import type {
	Assessment,
	ClassBlock,
	Course,
	Lecture,
	MaterialLanguage,
	Reading,
	Term,
} from "../../core/waffle/types.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import { WAFFLE_TIME_ZONE, WaffleNotFoundError, WaffleValidationError } from "./entries.ts";
import { applyIdempotent, requestFingerprint } from "./idempotency.ts";
import { indexRow, removeRow } from "./search-index.ts";
import { refreshTaskReminderRules } from "./tasks.ts";

// ---------------------------------------------------------------------------
// Shared write plumbing (the labels/tasks pattern)
// ---------------------------------------------------------------------------

export interface AcademicWriteOptions {
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

function runWrite<T>(
	opts: AcademicWriteOptions,
	fingerprint: string,
	fn: () => T,
): T {
	const key = opts.idempotencyKey;
	return key === undefined || key === ""
		? withTx(waffleDb(), fn)
		: applyIdempotent(key, opts.deviceId ?? null, fn, fingerprint);
}

function requireText(value: string, field: string): string {
	const text = value.trim();
	if (text === "") throw new WaffleValidationError(`${field} must not be empty`);
	return text;
}

function optionalText(value: string | null | undefined, field: string): string | null {
	if (value === null || value === undefined) return null;
	return requireText(value, field);
}

/** A calendar date in the one format the academic UI edits (`YYYY-MM-DD`). */
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validLocalDate(value: string, field: string): string {
	if (!LOCAL_DATE.test(value)) {
		throw new WaffleValidationError(`${field} must be a YYYY-MM-DD date`);
	}
	return value;
}

function optionalLocalDate(value: string | null | undefined, field: string): string | null {
	if (value === null || value === undefined) return null;
	return validLocalDate(value, field);
}

/** An instant: a full ISO value or a local `YYYY-MM-DD`, stored as UTC. */
function validInstant(value: string, field: string): string {
	try {
		return parseInstant(value, WAFFLE_TIME_ZONE).toISOString();
	} catch {
		throw new WaffleValidationError(`${field} must be an ISO-8601 instant or a date`);
	}
}

function optionalInstant(value: string | null | undefined, field: string): string | null {
	if (value === null || value === undefined) return null;
	return validInstant(value, field);
}

function optionalHex(value: string | null | undefined): string | null {
	if (value === null || value === undefined) return null;
	if (!isHexColor(value)) {
		throw new WaffleValidationError("color must be a hex colour such as #f5b841");
	}
	return value;
}

function requireNumber(value: number, field: string): number {
	if (!Number.isFinite(value)) throw new WaffleValidationError(`${field} must be a number`);
	return value;
}

function optionalNumber(value: number | null | undefined, field: string): number | null {
	if (value === null || value === undefined) return null;
	return requireNumber(value, field);
}

// ---------------------------------------------------------------------------
// Terms
// ---------------------------------------------------------------------------

interface TermRow {
	id: string;
	name: string;
	start_date: string | null;
	end_date: string | null;
	kind: string | null;
}

const TERM_COLUMNS = "id, name, start_date, end_date, kind";

function toTerm(row: TermRow): Term {
	return {
		id: row.id,
		name: row.name,
		startDate: row.start_date,
		endDate: row.end_date,
		kind: row.kind,
	};
}

function termRow(id: string): TermRow | undefined {
	return waffleDb().prepare(`SELECT ${TERM_COLUMNS} FROM terms WHERE id = ?`).get(id) as
		| TermRow
		| undefined;
}

function requireTermRow(id: string): TermRow {
	const row = termRow(id);
	if (row === undefined) throw new WaffleNotFoundError("term");
	return row;
}

function checkTermDates(startDate: string | null, endDate: string | null): void {
	if (startDate !== null && endDate !== null && startDate > endDate) {
		throw new WaffleValidationError("endDate must not be before startDate");
	}
}

export interface CreateTermInput {
	name: string;
	startDate?: string | null;
	endDate?: string | null;
	kind?: string | null;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

export function createTerm(input: CreateTermInput): Term {
	const name = requireText(input.name, "name");
	const startDate = optionalLocalDate(input.startDate, "startDate");
	const endDate = optionalLocalDate(input.endDate, "endDate");
	const kind = optionalText(input.kind, "kind");
	checkTermDates(startDate, endDate);
	const now = input.now ?? new Date();
	let changed = false;

	const term = runWrite(
		input,
		requestFingerprint({ name, startDate, endDate, kind }),
		() => {
			const id = newId(now.getTime());
			waffleDb()
				.prepare(`INSERT INTO terms (${TERM_COLUMNS}) VALUES (?, ?, ?, ?, ?)`)
				.run(id, name, startDate, endDate, kind);
			writeActivity({ now, kind: "term.created", entityType: "term", entityId: id, payload: { name } });
			changed = true;
			return toTerm(requireTermRow(id));
		},
	);
	if (changed) emit("waffle-changed", {});
	return term;
}

export interface TermPatch {
	name?: string;
	startDate?: string | null;
	endDate?: string | null;
	kind?: string | null;
}

export function updateTerm(id: string, patch: TermPatch, opts: AcademicWriteOptions = {}): Term {
	const now = opts.now ?? new Date();
	let changed = false;
	const updated = runWrite(opts, requestFingerprint({ id, patch }), () => {
		const existing = requireTermRow(id);
		const name = patch.name === undefined ? existing.name : requireText(patch.name, "name");
		const startDate =
			patch.startDate === undefined ? existing.start_date : optionalLocalDate(patch.startDate, "startDate");
		const endDate = patch.endDate === undefined ? existing.end_date : optionalLocalDate(patch.endDate, "endDate");
		const kind = patch.kind === undefined ? existing.kind : optionalText(patch.kind, "kind");
		checkTermDates(startDate, endDate);
		if (
			name === existing.name &&
			startDate === existing.start_date &&
			endDate === existing.end_date &&
			kind === existing.kind
		) {
			return toTerm(existing);
		}
		waffleDb()
			.prepare("UPDATE terms SET name = ?, start_date = ?, end_date = ?, kind = ? WHERE id = ?")
			.run(name, startDate, endDate, kind, id);
		writeActivity({
			now,
			kind: "term.updated",
			entityType: "term",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});
		changed = true;
		return toTerm(requireTermRow(id));
	});
	if (changed) emit("waffle-changed", {});
	return updated;
}

/**
 * Delete a term. Courses are records, never bystanders: a term that still
 * owns one is refused unless `cascade`, and the cascade only DETACHES
 * (`courses.term_id = NULL`) — the course rows survive.
 */
export function deleteTerm(id: string, opts: { cascade?: boolean } & AcademicWriteOptions = {}): void {
	const now = opts.now ?? new Date();
	const db = waffleDb();
	let changed = false;
	runWrite(opts, requestFingerprint({ id, cascade: opts.cascade === true }), () => {
		requireTermRow(id);
		const used = db.prepare("SELECT COUNT(*) AS n FROM courses WHERE term_id = ?").get(id) as {
			n: number;
		};
		if (used.n > 0 && opts.cascade !== true) {
			throw new WaffleValidationError("term still has courses; pass cascade=1 to detach them");
		}
		if (used.n > 0) db.prepare("UPDATE courses SET term_id = NULL WHERE term_id = ?").run(id);
		db.prepare("DELETE FROM terms WHERE id = ?").run(id);
		writeActivity({
			now,
			kind: "term.deleted",
			entityType: "term",
			entityId: id,
			payload: { detachedCourses: used.n },
		});
		changed = true;
	});
	if (changed) emit("waffle-changed", {});
}

export function getTerm(id: string): Term | null {
	const row = termRow(id);
	return row === undefined ? null : toTerm(row);
}

export function listTerms(): Term[] {
	const rows = waffleDb()
		.prepare(`SELECT ${TERM_COLUMNS} FROM terms ORDER BY COALESCE(start_date, '') DESC, name COLLATE NOCASE, id`)
		.all() as unknown as TermRow[];
	return rows.map(toTerm);
}

// ---------------------------------------------------------------------------
// Courses
// ---------------------------------------------------------------------------

interface CourseRow {
	id: string;
	term_id: string | null;
	code: string;
	title: string;
	instructor: string | null;
	credits: number | null;
	color: string | null;
	notes: string | null;
	/** `ar` | `ms` | `en` | NULL (segment 23, migration 2). */
	language: string | null;
	archived_at: string | null;
	created_at: string;
}

const COURSE_COLUMNS =
	"id, term_id, code, title, instructor, credits, color, notes, language, archived_at, created_at";

/** The course language vocabulary (language addendum L7); anything else is
 *  refused rather than stored. */
const COURSE_LANGUAGES = new Set(["ar", "ms", "en"]);

function validLanguage(value: string | null | undefined): MaterialLanguage | null {
	if (value === null || value === undefined) return null;
	if (!COURSE_LANGUAGES.has(value)) {
		throw new WaffleValidationError("language must be ar, ms or en");
	}
	return value as MaterialLanguage;
}

/** Read-side vocabulary check: a junk column value degrades to null instead
 *  of making the whole course unreadable. */
export function readLanguage(value: string | null | undefined): MaterialLanguage | null {
	if (value === null || value === undefined) return null;
	return COURSE_LANGUAGES.has(value) ? (value as MaterialLanguage) : null;
}

function toCourse(row: CourseRow): Course {
	return {
		id: row.id,
		termId: row.term_id,
		code: row.code,
		title: row.title,
		instructor: row.instructor,
		credits: row.credits,
		color: row.color,
		notes: row.notes,
		language: readLanguage(row.language),
		archivedAt: row.archived_at,
		createdAt: row.created_at,
	};
}

function courseRow(id: string): CourseRow | undefined {
	return waffleDb().prepare(`SELECT ${COURSE_COLUMNS} FROM courses WHERE id = ?`).get(id) as
		| CourseRow
		| undefined;
}

function requireCourseRow(id: string): CourseRow {
	const row = courseRow(id);
	if (row === undefined) throw new WaffleNotFoundError("course");
	return row;
}

function requireLiveCourse(id: string): CourseRow {
	const row = requireCourseRow(id);
	if (row.archived_at !== null) throw new WaffleValidationError("course is archived");
	return row;
}

function requireLiveTerm(termId: string | null): string {
	if (termId === null) throw new WaffleValidationError("termId is required");
	const row = termRow(termId);
	if (row === undefined) throw new WaffleNotFoundError("term");
	return row.id;
}

function validCredits(value: number | null | undefined): number | null {
	if (value === null || value === undefined) return null;
	if (!Number.isFinite(value) || value <= 0) {
		throw new WaffleValidationError("credits must be a positive number");
	}
	return value;
}

/** The id of a course whose lowercase code already exists in `termId`. */
function courseCodeTaken(termId: string, code: string, exceptId?: string): string | null {
	const row = waffleDb()
		.prepare("SELECT id FROM courses WHERE term_id = ? AND lower(code) = lower(?) AND id IS NOT ?")
		.get(termId, code, exceptId ?? null) as { id: string } | undefined;
	return row?.id ?? null;
}

/** Keep every linked task's `<CODE> — <title>` title in step with the course. */
function refreshLinkedTaskTitles(courseId: string, code: string, now: Date): void {
	const rows = waffleDb()
		.prepare(
			"SELECT a.id AS assessment_id, a.title AS title, a.task_id AS task_id FROM assessments a WHERE a.course_id = ? AND a.task_id IS NOT NULL",
		)
		.all(courseId) as unknown as { assessment_id: string; title: string; task_id: string }[];
	for (const row of rows) {
		const exists = waffleDb().prepare("SELECT 1 FROM tasks WHERE id = ?").get(row.task_id);
		if (exists === undefined) continue;
		const title = `${code} — ${row.title}`;
		waffleDb().prepare("UPDATE tasks SET title = ?, updated_at = ? WHERE id = ?").run(title, now.toISOString(), row.task_id);
		indexRow({ ownerType: "task", ownerId: row.task_id, title, body: "", extra: "" });
	}
}

function indexCourse(row: CourseRow): void {
	indexRow({
		ownerType: "course",
		ownerId: row.id,
		title: row.title,
		body: "",
		extra: [row.code, row.instructor ?? ""].join(" ").trim(),
	});
}

export interface CreateCourseInput {
	/** Required: a course belongs to a term. */
	termId: string;
	code: string;
	title: string;
	instructor?: string | null;
	credits?: number | null;
	color?: string | null;
	notes?: string | null;
	/** The target language a new material inherits (segment 23). */
	language?: MaterialLanguage | null;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

export function createCourse(input: CreateCourseInput): Course {
	const termId = requireLiveTerm(input.termId);
	const code = requireText(input.code, "code");
	const title = requireText(input.title, "title");
	const instructor = optionalText(input.instructor, "instructor");
	const credits = validCredits(input.credits);
	const color = optionalHex(input.color);
	const notes = optionalText(input.notes, "notes");
	const language = validLanguage(input.language);
	const now = input.now ?? new Date();
	let changed = false;

	const course = runWrite(
		input,
		requestFingerprint({ termId, code, title, instructor, credits, color, notes, language }),
		() => {
			if (courseCodeTaken(termId, code) !== null) {
				throw new WaffleValidationError(`course code "${code}" already exists in this term`);
			}
			const id = newId(now.getTime());
			waffleDb()
				.prepare(`INSERT INTO courses (${COURSE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
				.run(
					id,
					termId,
					code,
					title,
					instructor,
					credits,
					color,
					notes,
					language,
					null,
					now.toISOString(),
				);
			const row = requireCourseRow(id);
			indexCourse(row);
			writeActivity({
				now,
				kind: "course.created",
				entityType: "course",
				entityId: id,
				payload: { code, termId },
			});
			changed = true;
			return toCourse(row);
		},
	);
	if (changed) emit("waffle-changed", {});
	return course;
}

export interface CoursePatch {
	termId?: string;
	code?: string;
	title?: string;
	instructor?: string | null;
	credits?: number | null;
	color?: string | null;
	notes?: string | null;
	/** The target language (segment 23's course-header selector). */
	language?: MaterialLanguage | null;
}

export function updateCourse(id: string, patch: CoursePatch, opts: AcademicWriteOptions = {}): Course {
	const now = opts.now ?? new Date();
	let changed = false;
	const updated = runWrite(opts, requestFingerprint({ id, patch }), () => {
		const existing = requireCourseRow(id);
		const termId = patch.termId === undefined ? existing.term_id : requireLiveTerm(patch.termId);
		const code = patch.code === undefined ? existing.code : requireText(patch.code, "code");
		const title = patch.title === undefined ? existing.title : requireText(patch.title, "title");
		const instructor =
			patch.instructor === undefined ? existing.instructor : optionalText(patch.instructor, "instructor");
		const credits = patch.credits === undefined ? existing.credits : validCredits(patch.credits);
		const color = patch.color === undefined ? existing.color : optionalHex(patch.color);
		const notes = patch.notes === undefined ? existing.notes : optionalText(patch.notes, "notes");
		const language =
			patch.language === undefined ? readLanguage(existing.language) : validLanguage(patch.language);
		if (termId === null) throw new WaffleValidationError("termId is required");
		if (
			code === existing.code &&
			termId === existing.term_id &&
			title === existing.title &&
			instructor === existing.instructor &&
			credits === existing.credits &&
			color === existing.color &&
			notes === existing.notes &&
			language === (existing.language ?? null)
		) {
			return toCourse(existing);
		}
		if (courseCodeTaken(termId, code, id) !== null) {
			throw new WaffleValidationError(`course code "${code}" already exists in this term`);
		}
		waffleDb()
			.prepare(
				"UPDATE courses SET term_id = ?, code = ?, title = ?, instructor = ?, credits = ?, color = ?, notes = ?, language = ? WHERE id = ?",
			)
			.run(termId, code, title, instructor, credits, color, notes, language, id);
		const row = requireCourseRow(id);
		indexCourse(row);
		if (code !== existing.code || title !== existing.title) {
			refreshLinkedTaskTitles(id, code, now);
		}
		writeActivity({
			now,
			kind: "course.updated",
			entityType: "course",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});
		changed = true;
		return toCourse(row);
	});
	if (changed) emit("waffle-changed", {});
	return updated;
}

/**
 * Archive a course (never a hard delete). Refused while assessments exist
 * unless `cascade`, which archives every live task those assessments own —
 * the assessment rows themselves and the timetable rows survive.
 */
export function deleteCourse(id: string, opts: { cascade?: boolean } & AcademicWriteOptions = {}): void {
	const now = opts.now ?? new Date();
	const at = now.toISOString();
	const db = waffleDb();
	let changed = false;
	runWrite(opts, requestFingerprint({ id, cascade: opts.cascade === true }), () => {
		const existing = requireCourseRow(id);
		const assessments = db
			.prepare("SELECT id, task_id FROM assessments WHERE course_id = ?")
			.all(id) as unknown as { id: string; task_id: string | null }[];
		if (assessments.length > 0 && opts.cascade !== true) {
			throw new WaffleValidationError("course still has assessments; pass cascade=1 to archive its tasks");
		}
		let archivedTasks = 0;
		for (const assessment of assessments) {
			if (assessment.task_id === null) continue;
			const task = db
				.prepare("SELECT archived_at FROM tasks WHERE id = ?")
				.get(assessment.task_id) as { archived_at: string | null } | undefined;
			if (task === undefined || task.archived_at !== null) continue;
			db.prepare("UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?").run(
				at,
				at,
				assessment.task_id,
			);
			db.prepare(
				"UPDATE reminders SET next_fire_at = NULL, next_fire_occurrence = NULL, updated_at = ? WHERE task_id = ?",
			).run(at, assessment.task_id);
			archivedTasks += 1;
		}
		if (existing.archived_at === null) {
			db.prepare("UPDATE courses SET archived_at = ? WHERE id = ?").run(at, id);
		}
		writeActivity({
			now,
			kind: "course.archived",
			entityType: "course",
			entityId: id,
			payload: { cascade: opts.cascade === true, archivedTasks },
		});
		changed = true;
	});
	if (changed) emit("waffle-changed", {});
}

export function getCourse(id: string): Course | null {
	const row = courseRow(id);
	return row === undefined ? null : toCourse(row);
}

export interface ListCoursesQuery {
	termId?: string;
	includeArchived?: boolean;
}

/** Codes in display order; archived courses are hidden by default. */
export function listCourses(q: ListCoursesQuery = {}): Course[] {
	const where: string[] = [];
	const params: string[] = [];
	if (q.includeArchived !== true) where.push("archived_at IS NULL");
	if (q.termId !== undefined) {
		where.push("term_id = ?");
		params.push(q.termId);
	}
	const sql = `SELECT ${COURSE_COLUMNS} FROM courses${where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`} ORDER BY code COLLATE NOCASE, id`;
	return (waffleDb().prepare(sql).all(...params) as unknown as CourseRow[]).map(toCourse);
}

// ---------------------------------------------------------------------------
// Class blocks (the timetable)
// ---------------------------------------------------------------------------

interface BlockRow {
	id: string;
	course_id: string;
	weekday: number;
	start_min: number;
	end_min: number;
	room: string | null;
	kind: string | null;
	valid_from: string | null;
	valid_to: string | null;
	gcal_event_id: string | null;
}

const BLOCK_COLUMNS =
	"id, course_id, weekday, start_min, end_min, room, kind, valid_from, valid_to, gcal_event_id";

function toBlock(row: BlockRow): ClassBlock {
	return {
		id: row.id,
		courseId: row.course_id,
		weekday: row.weekday,
		startMin: row.start_min,
		endMin: row.end_min,
		room: row.room,
		kind: row.kind,
		validFrom: row.valid_from,
		validTo: row.valid_to,
		gcalEventId: row.gcal_event_id,
	};
}

function blockRow(id: string): BlockRow | undefined {
	return waffleDb().prepare(`SELECT ${BLOCK_COLUMNS} FROM class_blocks WHERE id = ?`).get(id) as
		| BlockRow
		| undefined;
}

function requireBlockRow(id: string): BlockRow {
	const row = blockRow(id);
	if (row === undefined) throw new WaffleNotFoundError("class block");
	return row;
}

function validWeekday(value: number): number {
	if (!Number.isInteger(value) || value < 1 || value > 7) {
		throw new WaffleValidationError("weekday must be an integer 1–7 (1 = Monday)");
	}
	return value;
}

function validMinute(value: number, field: string): number {
	if (!Number.isInteger(value) || value < 0 || value > 1439) {
		throw new WaffleValidationError(`${field} must be an integer minute 0–1439`);
	}
	return value;
}

function checkBlockRange(startMin: number, endMin: number): void {
	if (startMin >= endMin) throw new WaffleValidationError("startMin must be before endMin");
}

function checkBlockDates(validFrom: string | null, validTo: string | null): void {
	if (validFrom !== null && validTo !== null && validFrom > validTo) {
		throw new WaffleValidationError("validTo must not be before validFrom");
	}
}

export interface CreateBlockInput {
	courseId: string;
	weekday: number;
	startMin: number;
	endMin: number;
	room?: string | null;
	kind?: string | null;
	validFrom?: string | null;
	validTo?: string | null;
	/** Segment 12's mapping writes the created event id back through here. */
	gcalEventId?: string | null;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

export function createBlock(input: CreateBlockInput): ClassBlock {
	const courseId = requireLiveCourse(input.courseId).id;
	const weekday = validWeekday(input.weekday);
	const startMin = validMinute(input.startMin, "startMin");
	const endMin = validMinute(input.endMin, "endMin");
	checkBlockRange(startMin, endMin);
	const room = optionalText(input.room, "room");
	const kind = optionalText(input.kind, "kind");
	const validFrom = optionalLocalDate(input.validFrom, "validFrom");
	const validTo = optionalLocalDate(input.validTo, "validTo");
	checkBlockDates(validFrom, validTo);
	const gcalEventId = optionalText(input.gcalEventId, "gcalEventId");
	const now = input.now ?? new Date();
	let changed = false;

	const block = runWrite(
		input,
		requestFingerprint({ courseId, weekday, startMin, endMin, room, kind, validFrom, validTo, gcalEventId }),
		() => {
			const id = newId(now.getTime());
			waffleDb()
				.prepare(`INSERT INTO class_blocks (${BLOCK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
				.run(id, courseId, weekday, startMin, endMin, room, kind, validFrom, validTo, gcalEventId);
			writeActivity({
				now,
				kind: "class-block.created",
				entityType: "class_block",
				entityId: id,
				payload: { courseId, weekday, startMin, endMin },
			});
			changed = true;
			return toBlock(requireBlockRow(id));
		},
	);
	if (changed) emit("waffle-changed", {});
	return block;
}

export interface BlockPatch {
	weekday?: number;
	startMin?: number;
	endMin?: number;
	room?: string | null;
	kind?: string | null;
	validFrom?: string | null;
	validTo?: string | null;
	gcalEventId?: string | null;
}

export function updateBlock(id: string, patch: BlockPatch, opts: AcademicWriteOptions = {}): ClassBlock {
	const now = opts.now ?? new Date();
	let changed = false;
	const updated = runWrite(opts, requestFingerprint({ id, patch }), () => {
		const existing = requireBlockRow(id);
		const weekday = patch.weekday === undefined ? existing.weekday : validWeekday(patch.weekday);
		const startMin = patch.startMin === undefined ? existing.start_min : validMinute(patch.startMin, "startMin");
		const endMin = patch.endMin === undefined ? existing.end_min : validMinute(patch.endMin, "endMin");
		checkBlockRange(startMin, endMin);
		const room = patch.room === undefined ? existing.room : optionalText(patch.room, "room");
		const kind = patch.kind === undefined ? existing.kind : optionalText(patch.kind, "kind");
		const validFrom =
			patch.validFrom === undefined ? existing.valid_from : optionalLocalDate(patch.validFrom, "validFrom");
		const validTo =
			patch.validTo === undefined ? existing.valid_to : optionalLocalDate(patch.validTo, "validTo");
		checkBlockDates(validFrom, validTo);
		const gcalEventId =
			patch.gcalEventId === undefined ? existing.gcal_event_id : optionalText(patch.gcalEventId, "gcalEventId");
		if (
			weekday === existing.weekday &&
			startMin === existing.start_min &&
			endMin === existing.end_min &&
			room === existing.room &&
			kind === existing.kind &&
			validFrom === existing.valid_from &&
			validTo === existing.valid_to &&
			gcalEventId === existing.gcal_event_id
		) {
			return toBlock(existing);
		}
		waffleDb()
			.prepare(
				"UPDATE class_blocks SET weekday = ?, start_min = ?, end_min = ?, room = ?, kind = ?, valid_from = ?, valid_to = ?, gcal_event_id = ? WHERE id = ?",
			)
			.run(weekday, startMin, endMin, room, kind, validFrom, validTo, gcalEventId, id);
		writeActivity({
			now,
			kind: "class-block.updated",
			entityType: "class_block",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});
		changed = true;
		return toBlock(requireBlockRow(id));
	});
	if (changed) emit("waffle-changed", {});
	return updated;
}

export function deleteBlock(id: string, opts: AcademicWriteOptions = {}): void {
	const now = opts.now ?? new Date();
	let changed = false;
	runWrite(opts, requestFingerprint({ id }), () => {
		requireBlockRow(id);
		waffleDb().prepare("DELETE FROM class_blocks WHERE id = ?").run(id);
		writeActivity({
			now,
			kind: "class-block.deleted",
			entityType: "class_block",
			entityId: id,
			payload: {},
		});
		changed = true;
	});
	if (changed) emit("waffle-changed", {});
}

export function getBlock(id: string): ClassBlock | null {
	const row = blockRow(id);
	return row === undefined ? null : toBlock(row);
}

export interface ListBlocksQuery {
	courseId?: string;
}

/** The timetable: live courses only, weekday then start time. */
export function listBlocks(q: ListBlocksQuery = {}): ClassBlock[] {
	const params: string[] = [];
	let where = "c.archived_at IS NULL";
	if (q.courseId !== undefined) {
		where += " AND b.course_id = ?";
		params.push(q.courseId);
	}
	const sql =
		"SELECT b.id, b.course_id, b.weekday, b.start_min, b.end_min, b.room, b.kind, b.valid_from, b.valid_to, b.gcal_event_id " +
		`FROM class_blocks b JOIN courses c ON c.id = b.course_id WHERE ${where} ORDER BY b.weekday, b.start_min, b.end_min, b.id`;
	return (waffleDb().prepare(sql).all(...params) as unknown as BlockRow[]).map(toBlock);
}

/**
 * Segment 12's mapping read: one course's weekly slots, weekday then start.
 * An archived course has no timetable (design §8.6), so this returns [].
 */
export function courseBlocks(courseId: string): ClassBlock[] {
	const course = courseRow(courseId);
	if (course === undefined || course.archived_at !== null) return [];
	const rows = waffleDb()
		.prepare(
			`SELECT ${BLOCK_COLUMNS} FROM class_blocks WHERE course_id = ? ORDER BY weekday, start_min, end_min, id`,
		)
		.all(courseId) as unknown as BlockRow[];
	return rows.map(toBlock);
}

// ---------------------------------------------------------------------------
// Assessments — the task linkage lives here, nowhere else
// ---------------------------------------------------------------------------

interface AssessmentRow {
	id: string;
	course_id: string;
	title: string;
	kind: string;
	due_at: string | null;
	deadline_at: string | null;
	weight_pct: number | null;
	max_score: number | null;
	score: number | null;
	status: string;
	task_id: string | null;
	notes: string | null;
	created_at: string;
	updated_at: string;
}

const ASSESSMENT_COLUMNS =
	"id, course_id, title, kind, due_at, deadline_at, weight_pct, max_score, score, status, task_id, notes, created_at, updated_at";

function toAssessment(row: AssessmentRow): Assessment {
	return {
		id: row.id,
		courseId: row.course_id,
		title: row.title,
		kind: row.kind,
		dueAt: row.due_at,
		deadlineAt: row.deadline_at,
		weightPct: row.weight_pct,
		maxScore: row.max_score,
		score: row.score,
		status: row.status,
		taskId: row.task_id,
		notes: row.notes,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function assessmentRow(id: string): AssessmentRow | undefined {
	return waffleDb().prepare(`SELECT ${ASSESSMENT_COLUMNS} FROM assessments WHERE id = ?`).get(id) as
		| AssessmentRow
		| undefined;
}

function requireAssessmentRow(id: string): AssessmentRow {
	const row = assessmentRow(id);
	if (row === undefined) throw new WaffleNotFoundError("assessment");
	return row;
}

const ASSESSMENT_STATUSES = new Set(["open", "submitted", "graded", "missing"]);

function validStatus(value: string): string {
	const status = value.trim();
	if (!ASSESSMENT_STATUSES.has(status)) {
		throw new WaffleValidationError("status must be open, submitted, graded or missing");
	}
	return status;
}

function validWeight(value: number | null | undefined): number | null {
	if (value === null || value === undefined) return null;
	if (!Number.isFinite(value) || value < 0 || value > 100) {
		throw new WaffleValidationError("weightPct must be a number 0–100");
	}
	return value;
}

function validMaxScore(value: number | null | undefined): number | null {
	if (value === null || value === undefined) return null;
	if (!Number.isFinite(value) || value <= 0) {
		throw new WaffleValidationError("maxScore must be a positive number");
	}
	return value;
}

function validScore(value: number | null | undefined): number | null {
	if (value === null || value === undefined) return null;
	if (!Number.isFinite(value) || value < 0) {
		throw new WaffleValidationError("score must be a non-negative number");
	}
	return value;
}

function taskTitleOf(code: string, title: string): string {
	return `${code} — ${title}`;
}

/**
 * The one place that creates an assessment's task: same row shape
 * `createTask` writes, one activity row, the search index row, and the R1
 * automatic-reminder decision through segment 09's exported hook (so the
 * reminder is applied exactly once, on creation — brief 13.2 pitfall).
 */
function createLinkedTask(input: {
	assessmentId: string;
	code: string;
	title: string;
	dueAt: string;
	deadlineAt: string | null;
	now: Date;
}): string {
	const db = waffleDb();
	const taskId = newId(input.now.getTime());
	const at = input.now.toISOString();
	const title = taskTitleOf(input.code, input.title);
	db.prepare(
		"INSERT INTO tasks (id, project_id, section_id, parent_id, entry_id, title, notes, due_at, due_has_time, due_timezone, deadline_at, duration_min, priority, recurrence_rule, recurrence_mode, recurrence_dtstart, completed_at, completed_count, uncompletable, order_key, created_at, updated_at, archived_at, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
	).run(
		taskId,
		null,
		null,
		null,
		null,
		title,
		"",
		input.dueAt,
		1,
		WAFFLE_TIME_ZONE,
		input.deadlineAt,
		null,
		4,
		null,
		null,
		null,
		null,
		0,
		0,
		orderKey(null, null),
		at,
		at,
		null,
		"{}",
	);
	indexRow({ ownerType: "task", ownerId: taskId, title, body: "", extra: "" });
	writeActivity({
		now: input.now,
		kind: "task.created",
		entityType: "task",
		entityId: taskId,
		payload: { title, assessmentId: input.assessmentId },
	});
	db.prepare("UPDATE assessments SET task_id = ? WHERE id = ?").run(taskId, input.assessmentId);
	refreshTaskReminderRules(taskId, input.now);
	return taskId;
}

/** Remove an assessment's task the way `deleteTask(hard)` does. */
function hardDeleteTaskRows(taskId: string): void {
	const db = waffleDb();
	const children = db.prepare("SELECT id FROM tasks WHERE parent_id = ?").all(taskId) as unknown as {
		id: string;
	}[];
	for (const child of children) hardDeleteTaskRows(child.id);
	db.prepare("DELETE FROM reminders WHERE task_id = ?").run(taskId);
	db.prepare("DELETE FROM task_completions WHERE task_id = ?").run(taskId);
	db.prepare("DELETE FROM task_tags WHERE task_id = ?").run(taskId);
	db.prepare("DELETE FROM tasks WHERE id = ?").run(taskId);
	removeRow("task", taskId);
}

function indexAssessment(row: AssessmentRow): void {
	indexRow({
		ownerType: "assessment",
		ownerId: row.id,
		title: row.title,
		body: row.notes ?? "",
		extra: row.kind,
	});
}

export interface CreateAssessmentInput {
	courseId: string;
	title: string;
	kind: string;
	dueAt?: string | null;
	deadlineAt?: string | null;
	weightPct?: number | null;
	maxScore?: number | null;
	score?: number | null;
	status?: string;
	notes?: string | null;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

export function createAssessment(input: CreateAssessmentInput): Assessment {
	const course = requireLiveCourse(input.courseId);
	const title = requireText(input.title, "title");
	const kind = requireText(input.kind, "kind");
	const dueAt = optionalInstant(input.dueAt, "dueAt");
	const deadlineAt = optionalInstant(input.deadlineAt, "deadlineAt");
	const weightPct = validWeight(input.weightPct);
	const maxScore = validMaxScore(input.maxScore);
	const score = validScore(input.score);
	const status = input.status === undefined ? "open" : validStatus(input.status);
	const notes = optionalText(input.notes, "notes");
	const now = input.now ?? new Date();
	const at = now.toISOString();
	let changed = false;

	const assessment = runWrite(
		input,
		requestFingerprint({
			courseId: course.id,
			title,
			kind,
			dueAt,
			deadlineAt,
			weightPct,
			maxScore,
			score,
			status,
			notes,
		}),
		() => {
			const id = newId(now.getTime());
			waffleDb()
				.prepare(
					`INSERT INTO assessments (${ASSESSMENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					id,
					course.id,
					title,
					kind,
					dueAt,
					deadlineAt,
					weightPct,
					maxScore,
					score,
					status,
					null,
					notes,
					at,
					at,
				);
			if (dueAt !== null) {
				createLinkedTask({ assessmentId: id, code: course.code, title, dueAt, deadlineAt, now });
			}
			const row = requireAssessmentRow(id);
			indexAssessment(row);
			writeActivity({
				now,
				kind: "assessment.created",
				entityType: "assessment",
				entityId: id,
				payload: { courseId: course.id, title, dueAt },
			});
			changed = true;
			return toAssessment(row);
		},
	);
	if (changed) emit("waffle-changed", {});
	return assessment;
}

export interface AssessmentPatch {
	title?: string;
	kind?: string;
	dueAt?: string | null;
	deadlineAt?: string | null;
	weightPct?: number | null;
	maxScore?: number | null;
	score?: number | null;
	status?: string;
	notes?: string | null;
}

/**
 * Edit an assessment. A due/deadline/title change is written to the linked
 * task in the SAME transaction; a due date that appears on an assessment
 * that had none creates the one linked task. Status is written here too,
 * but task completion remains the authority (see `reconcileLinks`).
 */
export function updateAssessment(
	id: string,
	patch: AssessmentPatch,
	opts: AcademicWriteOptions = {},
): Assessment {
	const now = opts.now ?? new Date();
	const at = now.toISOString();
	const db = waffleDb();
	let changed = false;

	const updated = runWrite(opts, requestFingerprint({ id, patch }), () => {
		reconcileLinks(now);
		const existing = requireAssessmentRow(id);
		const course = requireCourseRow(existing.course_id);
		const title = patch.title === undefined ? existing.title : requireText(patch.title, "title");
		const kind = patch.kind === undefined ? existing.kind : requireText(patch.kind, "kind");
		const dueAt =
			patch.dueAt === undefined ? existing.due_at : optionalInstant(patch.dueAt, "dueAt");
		const deadlineAt =
			patch.deadlineAt === undefined
				? existing.deadline_at
				: optionalInstant(patch.deadlineAt, "deadlineAt");
		const weightPct = patch.weightPct === undefined ? existing.weight_pct : validWeight(patch.weightPct);
		const maxScore = patch.maxScore === undefined ? existing.max_score : validMaxScore(patch.maxScore);
		const score = patch.score === undefined ? existing.score : validScore(patch.score);
		const status = patch.status === undefined ? existing.status : validStatus(patch.status);
		const notes = patch.notes === undefined ? existing.notes : optionalText(patch.notes, "notes");

		const unchanged =
			title === existing.title &&
			kind === existing.kind &&
			dueAt === existing.due_at &&
			deadlineAt === existing.deadline_at &&
			weightPct === existing.weight_pct &&
			maxScore === existing.max_score &&
			score === existing.score &&
			status === existing.status &&
			notes === existing.notes;
		if (unchanged) return toAssessment(existing);

		db.prepare(
			"UPDATE assessments SET title = ?, kind = ?, due_at = ?, deadline_at = ?, weight_pct = ?, max_score = ?, score = ?, status = ?, notes = ?, updated_at = ? WHERE id = ?",
		).run(title, kind, dueAt, deadlineAt, weightPct, maxScore, score, status, notes, at, id);

		const linkedTaskId = existing.task_id;
		if (linkedTaskId !== null) {
			const task = db.prepare("SELECT id FROM tasks WHERE id = ?").get(linkedTaskId);
			if (task !== undefined) {
				const taskTitle = taskTitleOf(course.code, title);
				db.prepare(
					"UPDATE tasks SET title = ?, due_at = ?, due_has_time = ?, due_timezone = ?, deadline_at = ?, updated_at = ? WHERE id = ?",
				).run(
					taskTitle,
					dueAt,
					dueAt === null ? 0 : 1,
					dueAt === null ? null : WAFFLE_TIME_ZONE,
					deadlineAt,
					at,
					linkedTaskId,
				);
				indexRow({ ownerType: "task", ownerId: linkedTaskId, title: taskTitle, body: "", extra: "" });
				if (dueAt !== existing.due_at || deadlineAt !== existing.deadline_at) {
					refreshTaskReminderRules(linkedTaskId, now);
				}
			}
		} else if (dueAt !== null) {
			createLinkedTask({
				assessmentId: id,
				code: course.code,
				title,
				dueAt,
				deadlineAt,
				now,
			});
		}

		indexAssessment(requireAssessmentRow(id));
		writeActivity({
			now,
			kind: "assessment.updated",
			entityType: "assessment",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});
		changed = true;
		return toAssessment(requireAssessmentRow(id));
	});
	if (changed) emit("waffle-changed", {});
	return updated;
}

/**
 * Delete an assessment. A linked task is deleted with it ONLY when the
 * caller confirms (`cascade`); otherwise the store refuses with a 400 so no
 * record disappears silently (design §8.6).
 */
export function deleteAssessment(
	id: string,
	opts: { cascade?: boolean } & AcademicWriteOptions = {},
): void {
	const now = opts.now ?? new Date();
	let changed = false;
	runWrite(opts, requestFingerprint({ id, cascade: opts.cascade === true }), () => {
		reconcileLinks(now);
		const existing = requireAssessmentRow(id);
		const linked =
			existing.task_id === null
				? undefined
				: (waffleDb().prepare("SELECT id FROM tasks WHERE id = ?").get(existing.task_id) as
						| { id: string }
						| undefined);
		if (linked !== undefined && opts.cascade !== true) {
			throw new WaffleValidationError(
				"assessment has a linked task; pass cascade=1 to delete both",
			);
		}
		if (linked !== undefined) hardDeleteTaskRows(linked.id);
		waffleDb().prepare("DELETE FROM assessments WHERE id = ?").run(id);
		removeRow("assessment", id);
		writeActivity({
			now,
			kind: "assessment.deleted",
			entityType: "assessment",
			entityId: id,
			payload: { cascade: opts.cascade === true, taskId: linked?.id ?? null },
		});
		changed = true;
	});
	if (changed) emit("waffle-changed", {});
}

export interface ListAssessmentsQuery {
	courseId?: string;
	status?: string;
}

/** Due order (undated last), reconciled before it answers. */
export function listAssessments(q: ListAssessmentsQuery = {}): Assessment[] {
	reconcileLinks();
	const where: string[] = [];
	const params: string[] = [];
	if (q.courseId !== undefined) {
		where.push("course_id = ?");
		params.push(q.courseId);
	}
	if (q.status !== undefined) {
		where.push("status = ?");
		params.push(q.status);
	}
	const sql = `SELECT ${ASSESSMENT_COLUMNS} FROM assessments${where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`} ORDER BY due_at IS NULL, due_at, created_at, id`;
	return (waffleDb().prepare(sql).all(...params) as unknown as AssessmentRow[]).map(toAssessment);
}

export function getAssessment(id: string): Assessment | null {
	reconcileLinks();
	const row = assessmentRow(id);
	return row === undefined ? null : toAssessment(row);
}

/** The assessment behind a task, for the task drawer's back-link (if any). */
export function getAssessmentByTask(taskId: string): Assessment | null {
	reconcileLinks();
	const row = waffleDb()
		.prepare(`SELECT ${ASSESSMENT_COLUMNS} FROM assessments WHERE task_id = ?`)
		.get(taskId) as AssessmentRow | undefined;
	return row === undefined ? null : toAssessment(row);
}

export interface CourseGrade {
	courseId: string;
	grade: GradeResult;
	assessments: Assessment[];
}

/** The grade route's one call: the arithmetic plus the rows it was made of. */
export function courseGrade(courseId: string): CourseGrade {
	const course = requireCourseRow(courseId);
	reconcileLinks();
	const rows = waffleDb()
		.prepare(
			`SELECT ${ASSESSMENT_COLUMNS} FROM assessments WHERE course_id = ? ORDER BY due_at IS NULL, due_at, created_at, id`,
		)
		.all(course.id) as unknown as AssessmentRow[];
	const assessments = rows.map(toAssessment);
	return { courseId: course.id, grade: computeGrade(assessments), assessments };
}

/**
 * The one reconciliation pass: a task write happens in segment 09's module,
 * so this store learns the fact from `waffle-changed` (and every academic
 * read re-checks). It never emits — a refetch that heals is the design's
 * notify-then-fetch contract.
 *
 * - a missing or archived task means the link is gone and the assessment is
 *   open again (the record is never destroyed);
 * - a live task is the authority for due/deadline, and completion flips
 *   open ↔ submitted (a manually graded/missing status is left alone);
 * - a reading/lecture's entry reference is dropped when its row is gone or
 *   archived — a reference, never a copy (design §8.6).
 */
function reconcileLinks(now: Date = new Date()): void {
	const db = waffleDb();
	const at = now.toISOString();
	db.prepare(
		`UPDATE assessments SET task_id = NULL,
			status = CASE WHEN status = 'submitted' THEN 'open' ELSE status END,
			updated_at = ?
		WHERE task_id IS NOT NULL
			AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = assessments.task_id AND t.archived_at IS NULL)`,
	).run(at);
	db.prepare(
		`UPDATE assessments SET
			due_at = (SELECT t.due_at FROM tasks t WHERE t.id = assessments.task_id),
			deadline_at = (SELECT t.deadline_at FROM tasks t WHERE t.id = assessments.task_id),
			status = CASE WHEN status IN ('open', 'submitted')
				THEN (CASE WHEN (SELECT t.completed_at FROM tasks t WHERE t.id = assessments.task_id) IS NOT NULL
					THEN 'submitted' ELSE 'open' END)
				ELSE status END,
			updated_at = ?
		WHERE task_id IS NOT NULL
			AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = assessments.task_id AND t.archived_at IS NULL)
			AND (
				due_at IS NOT (SELECT t.due_at FROM tasks t WHERE t.id = assessments.task_id)
				OR deadline_at IS NOT (SELECT t.deadline_at FROM tasks t WHERE t.id = assessments.task_id)
				OR (status IN ('open', 'submitted') AND status <> (CASE WHEN (SELECT t.completed_at FROM tasks t WHERE t.id = assessments.task_id) IS NOT NULL THEN 'submitted' ELSE 'open' END))
			)`,
	).run(at);
	db.prepare(
		"UPDATE readings SET entry_id = NULL WHERE entry_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.id = readings.entry_id AND e.archived_at IS NULL)",
	).run();
	db.prepare(
		"UPDATE lectures SET entry_id = NULL WHERE entry_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.id = lectures.entry_id AND e.archived_at IS NULL)",
	).run();
}

// Task writes belong to segment 09's store. The bus is the seam: when it
// says the Waffle surfaces changed, this store re-checks its two references
// in the same tick (synchronous emit), so no open client can fetch a moment
// where the assessment and its task disagree.
subscribe(() => {
	reconcileLinks();
});

// ---------------------------------------------------------------------------
// Readings — a status of their own, an entry link that is only a reference
// ---------------------------------------------------------------------------

interface ReadingRow {
	id: string;
	course_id: string;
	title: string;
	source: string | null;
	pages: string | null;
	due_at: string | null;
	status: string;
	entry_id: string | null;
}

const READING_COLUMNS = "id, course_id, title, source, pages, due_at, status, entry_id";

const READING_STATUSES = new Set(["unread", "reading", "done"]);

function validReadingStatus(value: string): string {
	const status = value.trim();
	if (!READING_STATUSES.has(status)) {
		throw new WaffleValidationError("status must be unread, reading or done");
	}
	return status;
}

function toReading(row: ReadingRow): Reading {
	return {
		id: row.id,
		courseId: row.course_id,
		title: row.title,
		source: row.source,
		pages: row.pages,
		dueAt: row.due_at,
		status: row.status,
		entryId: row.entry_id,
	};
}

function readingRow(id: string): ReadingRow | undefined {
	return waffleDb().prepare(`SELECT ${READING_COLUMNS} FROM readings WHERE id = ?`).get(id) as
		| ReadingRow
		| undefined;
}

function requireReadingRow(id: string): ReadingRow {
	const row = readingRow(id);
	if (row === undefined) throw new WaffleNotFoundError("reading");
	return row;
}

/** An entry reference must point at a live log row; it is never a copy. */
function requireLiveEntry(entryId: string | null): string | null {
	if (entryId === null) return null;
	const row = waffleDb()
		.prepare("SELECT 1 FROM entries WHERE id = ? AND archived_at IS NULL")
		.get(entryId);
	if (row === undefined) throw new WaffleNotFoundError("entry");
	return entryId;
}

function indexReading(row: ReadingRow): void {
	indexRow({
		ownerType: "reading",
		ownerId: row.id,
		title: row.title,
		body: [row.source ?? "", row.pages ?? ""].join(" ").trim(),
		extra: "",
	});
}

export interface CreateReadingInput {
	courseId: string;
	title: string;
	source?: string | null;
	pages?: string | null;
	dueAt?: string | null;
	status?: string;
	entryId?: string | null;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

export function createReading(input: CreateReadingInput): Reading {
	const course = requireLiveCourse(input.courseId);
	const title = requireText(input.title, "title");
	const source = optionalText(input.source, "source");
	const pages = optionalText(input.pages, "pages");
	const dueAt = optionalInstant(input.dueAt, "dueAt");
	const status = input.status === undefined ? "unread" : validReadingStatus(input.status);
	const entryId = requireLiveEntry(input.entryId === undefined ? null : input.entryId);
	const now = input.now ?? new Date();
	let changed = false;

	const reading = runWrite(
		input,
		requestFingerprint({ courseId: course.id, title, source, pages, dueAt, status, entryId }),
		() => {
			const id = newId(now.getTime());
			waffleDb()
				.prepare(`INSERT INTO readings (${READING_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
				.run(id, course.id, title, source, pages, dueAt, status, entryId);
			const row = requireReadingRow(id);
			indexReading(row);
			writeActivity({
				now,
				kind: "reading.created",
				entityType: "reading",
				entityId: id,
				payload: { courseId: course.id, title },
			});
			changed = true;
			return toReading(row);
		},
	);
	if (changed) emit("waffle-changed", {});
	return reading;
}

export interface ReadingPatch {
	title?: string;
	source?: string | null;
	pages?: string | null;
	dueAt?: string | null;
	status?: string;
	entryId?: string | null;
}

export function updateReading(id: string, patch: ReadingPatch, opts: AcademicWriteOptions = {}): Reading {
	const now = opts.now ?? new Date();
	let changed = false;
	const updated = runWrite(opts, requestFingerprint({ id, patch }), () => {
		const existing = requireReadingRow(id);
		const title = patch.title === undefined ? existing.title : requireText(patch.title, "title");
		const source = patch.source === undefined ? existing.source : optionalText(patch.source, "source");
		const pages = patch.pages === undefined ? existing.pages : optionalText(patch.pages, "pages");
		const dueAt = patch.dueAt === undefined ? existing.due_at : optionalInstant(patch.dueAt, "dueAt");
		const status = patch.status === undefined ? existing.status : validReadingStatus(patch.status);
		const entryId =
			patch.entryId === undefined ? existing.entry_id : requireLiveEntry(patch.entryId);
		if (
			title === existing.title &&
			source === existing.source &&
			pages === existing.pages &&
			dueAt === existing.due_at &&
			status === existing.status &&
			entryId === existing.entry_id
		) {
			return toReading(existing);
		}
		waffleDb()
			.prepare(
				"UPDATE readings SET title = ?, source = ?, pages = ?, due_at = ?, status = ?, entry_id = ? WHERE id = ?",
			)
			.run(title, source, pages, dueAt, status, entryId, id);
		const row = requireReadingRow(id);
		indexReading(row);
		writeActivity({
			now,
			kind: "reading.updated",
			entityType: "reading",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});
		changed = true;
		return toReading(row);
	});
	if (changed) emit("waffle-changed", {});
	return updated;
}

export function deleteReading(id: string, opts: AcademicWriteOptions = {}): void {
	const now = opts.now ?? new Date();
	let changed = false;
	runWrite(opts, requestFingerprint({ id }), () => {
		requireReadingRow(id);
		waffleDb().prepare("DELETE FROM readings WHERE id = ?").run(id);
		removeRow("reading", id);
		writeActivity({ now, kind: "reading.deleted", entityType: "reading", entityId: id, payload: {} });
		changed = true;
	});
	if (changed) emit("waffle-changed", {});
}

export function getReading(id: string): Reading | null {
	reconcileLinks();
	const row = readingRow(id);
	return row === undefined ? null : toReading(row);
}

export interface ListReadingsQuery {
	courseId?: string;
	status?: string;
}

export function listReadings(q: ListReadingsQuery = {}): Reading[] {
	reconcileLinks();
	const where: string[] = [];
	const params: string[] = [];
	if (q.courseId !== undefined) {
		where.push("course_id = ?");
		params.push(q.courseId);
	}
	if (q.status !== undefined) {
		where.push("status = ?");
		params.push(q.status);
	}
	const sql = `SELECT ${READING_COLUMNS} FROM readings${where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`} ORDER BY due_at IS NULL, due_at, title COLLATE NOCASE, id`;
	return (waffleDb().prepare(sql).all(...params) as unknown as ReadingRow[]).map(toReading);
}

/** A course's workload, due first, undated last. */
export function courseReadings(courseId: string): Reading[] {
	const course = courseRow(courseId);
	if (course === undefined) return [];
	return listReadings({ courseId });
}

// ---------------------------------------------------------------------------
// Lectures — the bridge to the graph
// ---------------------------------------------------------------------------

interface LectureRow {
	id: string;
	course_id: string;
	on_date: string;
	topic: string | null;
	session_id: string | null;
	source_id: string | null;
	entry_id: string | null;
}

const LECTURE_COLUMNS = "id, course_id, on_date, topic, session_id, source_id, entry_id";

function toLecture(row: LectureRow): Lecture {
	return {
		id: row.id,
		courseId: row.course_id,
		onDate: row.on_date,
		topic: row.topic,
		sessionId: row.session_id,
		sourceId: row.source_id,
		entryId: row.entry_id,
	};
}

function lectureRow(id: string): LectureRow | undefined {
	return waffleDb().prepare(`SELECT ${LECTURE_COLUMNS} FROM lectures WHERE id = ?`).get(id) as
		| LectureRow
		| undefined;
}

function requireLectureRow(id: string): LectureRow {
	const row = lectureRow(id);
	if (row === undefined) throw new WaffleNotFoundError("lecture");
	return row;
}

function indexLecture(row: LectureRow): void {
	indexRow({
		ownerType: "lecture",
		ownerId: row.id,
		title: row.topic ?? "",
		body: "",
		extra: row.on_date,
	});
}

export interface CreateLectureInput {
	courseId: string;
	onDate: string;
	topic?: string | null;
	/** An existing chat (session) — an opaque reference to this store. */
	sessionId?: string | null;
	/** An imported source id — an opaque reference to this store. */
	sourceId?: string | null;
	entryId?: string | null;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

export function createLecture(input: CreateLectureInput): Lecture {
	const course = requireLiveCourse(input.courseId);
	const onDate = validLocalDate(input.onDate, "onDate");
	const topic = optionalText(input.topic, "topic");
	const sessionId = optionalText(input.sessionId, "sessionId");
	const sourceId = optionalText(input.sourceId, "sourceId");
	const entryId = requireLiveEntry(input.entryId === undefined ? null : input.entryId);
	const now = input.now ?? new Date();
	let changed = false;

	const lecture = runWrite(
		input,
		requestFingerprint({ courseId: course.id, onDate, topic, sessionId, sourceId, entryId }),
		() => {
			const id = newId(now.getTime());
			waffleDb()
				.prepare(`INSERT INTO lectures (${LECTURE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`)
				.run(id, course.id, onDate, topic, sessionId, sourceId, entryId);
			const row = requireLectureRow(id);
			indexLecture(row);
			writeActivity({
				now,
				kind: "lecture.created",
				entityType: "lecture",
				entityId: id,
				payload: { courseId: course.id, onDate },
			});
			changed = true;
			return toLecture(row);
		},
	);
	if (changed) emit("waffle-changed", {});
	return lecture;
}

export interface LecturePatch {
	onDate?: string;
	topic?: string | null;
	sessionId?: string | null;
	sourceId?: string | null;
	entryId?: string | null;
}

export function updateLecture(id: string, patch: LecturePatch, opts: AcademicWriteOptions = {}): Lecture {
	const now = opts.now ?? new Date();
	let changed = false;
	const updated = runWrite(opts, requestFingerprint({ id, patch }), () => {
		const existing = requireLectureRow(id);
		const onDate = patch.onDate === undefined ? existing.on_date : validLocalDate(patch.onDate, "onDate");
		const topic = patch.topic === undefined ? existing.topic : optionalText(patch.topic, "topic");
		const sessionId =
			patch.sessionId === undefined ? existing.session_id : optionalText(patch.sessionId, "sessionId");
		const sourceId =
			patch.sourceId === undefined ? existing.source_id : optionalText(patch.sourceId, "sourceId");
		const entryId =
			patch.entryId === undefined ? existing.entry_id : requireLiveEntry(patch.entryId);
		if (
			onDate === existing.on_date &&
			topic === existing.topic &&
			sessionId === existing.session_id &&
			sourceId === existing.source_id &&
			entryId === existing.entry_id
		) {
			return toLecture(existing);
		}
		waffleDb()
			.prepare(
				"UPDATE lectures SET on_date = ?, topic = ?, session_id = ?, source_id = ?, entry_id = ? WHERE id = ?",
			)
			.run(onDate, topic, sessionId, sourceId, entryId, id);
		const row = requireLectureRow(id);
		indexLecture(row);
		writeActivity({
			now,
			kind: "lecture.updated",
			entityType: "lecture",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});
		changed = true;
		return toLecture(row);
	});
	if (changed) emit("waffle-changed", {});
	return updated;
}

export function deleteLecture(id: string, opts: AcademicWriteOptions = {}): void {
	const now = opts.now ?? new Date();
	let changed = false;
	runWrite(opts, requestFingerprint({ id }), () => {
		requireLectureRow(id);
		waffleDb().prepare("DELETE FROM lectures WHERE id = ?").run(id);
		removeRow("lecture", id);
		writeActivity({ now, kind: "lecture.deleted", entityType: "lecture", entityId: id, payload: {} });
		changed = true;
	});
	if (changed) emit("waffle-changed", {});
}

export function getLecture(id: string): Lecture | null {
	reconcileLinks();
	const row = lectureRow(id);
	return row === undefined ? null : toLecture(row);
}

export interface ListLecturesQuery {
	courseId?: string;
}

export function listLectures(q: ListLecturesQuery = {}): Lecture[] {
	reconcileLinks();
	const params: string[] = [];
	const where = q.courseId === undefined ? "" : " WHERE course_id = ?";
	if (q.courseId !== undefined) params.push(q.courseId);
	const sql = `SELECT ${LECTURE_COLUMNS} FROM lectures${where} ORDER BY on_date, id`;
	return (waffleDb().prepare(sql).all(...params) as unknown as LectureRow[]).map(toLecture);
}
