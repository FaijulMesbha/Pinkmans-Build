/**
 * PROJECTS AND SECTIONS (segment 09, task 09.1, design §7.2, §8.4).
 *
 * The store for the two containers a task lives in: a project/area and a
 * board section. One module owns every SQL statement over `projects`,
 * `sections` and the `tasks` rows it must touch when a project is deleted;
 * routes compose these functions and never contain SQL.
 *
 * ONE LEVEL, PINNED: `projects.parent_id` nests exactly one level — a child
 * may not have a child (design §7.2's `parent_id` + the brief's "a child
 * cannot have a child"). A child is always `kind = "project"`; only a root
 * row can be an `area`.
 *
 * DELETE IS A REFUSAL, THEN AN ARCHIVE: a project that still holds live
 * tasks is refused unless the caller says `{ cascade: true }`. Cascade
 * ARCHIVES those tasks (design: "archives the tasks, never hard-deletes
 * them"), archives the project and its child projects, and removes the
 * sections (a section has no meaning without its project).
 *
 * Every mutation writes one `activity` row and emits one `waffle-changed`
 * (design §13, brief "notify, don't push"). Writes accept an optional
 * `idempotencyKey`; a replay returns the first result and writes nothing.
 *
 * Time and ids come from the injected `now` / core `newId`, so the store is
 * deterministic under test.
 */

import { emit } from "../../core/events.ts";
import { isHexColor } from "../../core/settings.ts";
import { newId, orderKey } from "../../core/waffle/ids.ts";
import type { Project, ProjectKind, Section } from "../../core/waffle/types.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import { WaffleNotFoundError, WaffleValidationError } from "./entries.ts";
import { applyIdempotent, requestFingerprint } from "./idempotency.ts";

// ---------------------------------------------------------------------------
// Rows and mapping
// ---------------------------------------------------------------------------

interface ProjectRow {
	id: string;
	parent_id: string | null;
	kind: string;
	name: string;
	color: string | null;
	sort: string | null;
	archived_at: string | null;
	created_at: string;
}

interface SectionRow {
	id: string;
	project_id: string;
	name: string;
	sort: string | null;
}

function toProject(row: ProjectRow): Project {
	return {
		id: row.id,
		parentId: row.parent_id,
		kind: row.kind as ProjectKind,
		name: row.name,
		color: row.color,
		sort: row.sort,
		archivedAt: row.archived_at,
		createdAt: row.created_at,
	};
}

function toSection(row: SectionRow): Section {
	return { id: row.id, projectId: row.project_id, name: row.name, sort: row.sort };
}

const PROJECT_COLUMNS = "id, parent_id, kind, name, color, sort, archived_at, created_at";
const SECTION_COLUMNS = "id, project_id, name, sort";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/**
 * Run `fn` under an idempotency key when one is given (the key and the rows
 * commit in one transaction), or under a plain transaction otherwise. `fn`
 * must NOT open its own transaction.
 */
function runWrite<T>(
	key: string | undefined,
	deviceId: string | null,
	fingerprint: string,
	fn: () => T,
): T {
	return key === undefined || key === ""
		? withTx(waffleDb(), fn)
		: applyIdempotent(key, deviceId, fn, fingerprint);
}

function projectRow(id: string): ProjectRow | undefined {
	return waffleDb()
		.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`)
		.get(id) as ProjectRow | undefined;
}

/** The next `sort` key at the end of a list (projects or pinned views). */
function appendSort(last: string | null): string {
	return orderKey(last, null);
}

function lastProjectSort(parentId: string | null): string | null {
	const row = waffleDb()
		.prepare(
			`SELECT sort FROM projects WHERE parent_id IS ? AND sort IS NOT NULL ORDER BY sort DESC LIMIT 1`,
		)
		.get(parentId) as { sort: string } | undefined;
	return row?.sort ?? null;
}

function requireProject(id: string): ProjectRow {
	const row = projectRow(id);
	if (row === undefined || row.archived_at !== null) throw new WaffleNotFoundError("project");
	return row;
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export interface CreateProjectInput {
	name: string;
	/** One level only: the parent must be a root project/area. */
	parentId?: string | null;
	kind?: ProjectKind;
	color?: string | null;
	sort?: string;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

/** Create a root project/area or a one-level child. */
export function createProject(input: CreateProjectInput): Project {
	const name = input.name.trim();
	if (name === "") throw new WaffleValidationError("project name must not be empty");
	const kind = input.kind ?? "project";
	if (kind !== "project" && kind !== "area") {
		throw new WaffleValidationError('kind must be "project" or "area"');
	}
	const color = input.color ?? null;
	if (color !== null && !isHexColor(color)) {
		throw new WaffleValidationError("color must be a hex colour such as #f5b841");
	}

	const parentId = input.parentId ?? null;
	if (parentId !== null) {
		const parent = projectRow(parentId);
		if (parent === undefined || parent.archived_at !== null) {
			throw new WaffleNotFoundError("parent project");
		}
		if (parent.parent_id !== null) {
			throw new WaffleValidationError("a project nests one level: the parent already has a parent");
		}
		if (kind === "area") throw new WaffleValidationError("a nested project is always a project");
	}

	const now = input.now ?? new Date();
	const db = waffleDb();
	let changed = false;
	const project = runWrite(
		input.idempotencyKey,
		input.deviceId ?? null,
		requestFingerprint({ name, parentId, kind, color, sort: input.sort ?? null }),
		() => {
			const sort = input.sort ?? appendSort(lastProjectSort(parentId));
			const id = newId(now.getTime());
			db.prepare(
				`INSERT INTO projects (${PROJECT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(id, parentId, kind, name, color, sort, null, now.toISOString());
			writeActivity({
				now,
				kind: "project.created",
				entityType: "project",
				entityId: id,
				payload: { name, parentId, kind },
			});
			changed = true;
			const row = projectRow(id);
			if (row === undefined) throw new Error("project insert did not persist");
			return toProject(row);
		},
	);
	if (changed) emit("waffle-changed", {});
	return project;
}

export interface UpdateProjectPatch {
	name?: string;
	color?: string | null;
	kind?: ProjectKind;
	sort?: string;
}

/** Patch the editable words of a project. One activity row, one event. */
export function updateProject(id: string, patch: UpdateProjectPatch): Project {
	const now = new Date();
	const db = waffleDb();
	let changed = false;
	const updated = withTx(db, () => {
		const existing = requireProject(id);
		const sets: string[] = [];
		const params: (string | null)[] = [];
		if (patch.name !== undefined) {
			const name = patch.name.trim();
			if (name === "") throw new WaffleValidationError("project name must not be empty");
			sets.push("name = ?");
			params.push(name);
		}
		if (patch.color !== undefined) {
			if (patch.color !== null && !isHexColor(patch.color)) {
				throw new WaffleValidationError("color must be a hex colour such as #f5b841");
			}
			sets.push("color = ?");
			params.push(patch.color);
		}
		if (patch.kind !== undefined) {
			if (patch.kind !== "project" && patch.kind !== "area") {
				throw new WaffleValidationError('kind must be "project" or "area"');
			}
			if (patch.kind === "area" && existing.parent_id !== null) {
				throw new WaffleValidationError("a nested project is always a project");
			}
			sets.push("kind = ?");
			params.push(patch.kind);
		}
		if (patch.sort !== undefined) {
			sets.push("sort = ?");
			params.push(patch.sort);
		}
		if (sets.length === 0) return toProject(existing);
		changed = true;
		db.prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);
		writeActivity({
			now,
			kind: "project.updated",
			entityType: "project",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});
		const row = projectRow(id);
		if (row === undefined) throw new Error("project update did not persist");
		return toProject(row);
	});
	if (changed) emit("waffle-changed", {});
	return updated;
}

export interface DeleteProjectOptions {
	/** Archive the project's live tasks instead of refusing. */
	cascade?: boolean;
}

/**
 * Delete (archive) a project. Refused while it still holds live tasks —
 * in the project, its sections, or its child projects — unless `cascade`.
 * Cascade archives those tasks; nothing is ever hard-deleted.
 */
export function deleteProject(id: string, opts: DeleteProjectOptions = {}): void {
	const now = new Date();
	const cascade = opts.cascade === true;
	const db = waffleDb();

	withTx(db, () => {
		requireProject(id);
		const scopeIds = [
			id,
			...(
				db.prepare("SELECT id FROM projects WHERE parent_id = ? AND archived_at IS NULL").all(id) as {
					id: string;
				}[]
			).map((row) => row.id),
		];
		const placeholders = scopeIds.map(() => "?").join(", ");
		const liveTasks = db
			.prepare(
				`SELECT id FROM tasks WHERE archived_at IS NULL AND (
					project_id IN (${placeholders})
					OR section_id IN (SELECT id FROM sections WHERE project_id IN (${placeholders}))
				)`,
			)
			.all(...scopeIds, ...scopeIds) as unknown as { id: string }[];

		if (liveTasks.length > 0 && !cascade) {
			throw new WaffleValidationError(
				`project still holds ${liveTasks.length} task(s); pass { cascade: true } to archive them`,
			);
		}

		const at = now.toISOString();
		if (liveTasks.length > 0) {
			const archive = db.prepare(
				"UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
			);
			// An archived task must not fire: cancel its reminder cache (soft
			// delete in tasks.ts does the same).
			const cancelReminders = db.prepare(
				"UPDATE reminders SET next_fire_at = NULL, next_fire_occurrence = NULL, snoozed_until = NULL, updated_at = ? WHERE task_id = ?",
			);
			for (const task of liveTasks) {
				archive.run(at, at, task.id);
				cancelReminders.run(at, task.id);
			}
		}
		const deleteSections = db.prepare("DELETE FROM sections WHERE project_id = ?");
		for (const scopeId of scopeIds) deleteSections.run(scopeId);
		db.prepare("UPDATE projects SET archived_at = ? WHERE id = ?").run(at, id);
		for (const scopeId of scopeIds.slice(1)) {
			db.prepare("UPDATE projects SET archived_at = ? WHERE id = ?").run(at, scopeId);
		}
		writeActivity({
			now,
			kind: "project.deleted",
			entityType: "project",
			entityId: id,
			payload: { cascade, archivedTasks: liveTasks.length, childProjects: scopeIds.length - 1 },
		});
	});

	emit("waffle-changed", {});
}

/** One project, archived or not. */
export function getProject(id: string): Project | null {
	const row = projectRow(id);
	return row === undefined ? null : toProject(row);
}

export interface ListProjectsQuery {
	/** `undefined` = every root; a string = children of that project. */
	parentId?: string | null;
	includeArchived?: boolean;
}

/** Projects in manual order (roots or one parent's children). */
export function listProjects(q: ListProjectsQuery = {}): Project[] {
	const where: string[] = [];
	const params: (string | null)[] = [];
	if (q.parentId !== undefined) {
		where.push("parent_id IS ?");
		params.push(q.parentId);
	}
	if (q.includeArchived !== true) where.push("archived_at IS NULL");
	const rows = waffleDb()
		.prepare(
			`SELECT ${PROJECT_COLUMNS} FROM projects ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY parent_id IS NOT NULL, sort IS NULL, sort, id`,
		)
		.all(...params) as unknown as ProjectRow[];
	return rows.map(toProject);
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

export interface CreateSectionInput {
	projectId: string;
	name: string;
	sort?: string;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

/** Add one board column to a project. */
export function createSection(input: CreateSectionInput): Section {
	const name = input.name.trim();
	if (name === "") throw new WaffleValidationError("section name must not be empty");
	const now = input.now ?? new Date();
	const db = waffleDb();
	let changed = false;
	const section = runWrite(
		input.idempotencyKey,
		input.deviceId ?? null,
		requestFingerprint({ projectId: input.projectId, name, sort: input.sort ?? null }),
		() => {
			const project = projectRow(input.projectId);
			if (project === undefined || project.archived_at !== null) {
				throw new WaffleNotFoundError("project");
			}
			const last = db
				.prepare(
					"SELECT sort FROM sections WHERE project_id = ? AND sort IS NOT NULL ORDER BY sort DESC LIMIT 1",
				)
				.get(input.projectId) as { sort: string } | undefined;
			const sort = input.sort ?? appendSort(last?.sort ?? null);
			const id = newId(now.getTime());
			db.prepare(`INSERT INTO sections (${SECTION_COLUMNS}) VALUES (?, ?, ?, ?)`).run(
				id,
				input.projectId,
				name,
				sort,
			);
			writeActivity({
				now,
				kind: "section.created",
				entityType: "section",
				entityId: id,
				payload: { projectId: input.projectId, name },
			});
			changed = true;
			const row = db
				.prepare(`SELECT ${SECTION_COLUMNS} FROM sections WHERE id = ?`)
				.get(id) as SectionRow | undefined;
			if (row === undefined) throw new Error("section insert did not persist");
			return toSection(row);
		},
	);
	if (changed) emit("waffle-changed", {});
	return section;
}

function sectionRow(id: string): SectionRow | undefined {
	return waffleDb().prepare(`SELECT ${SECTION_COLUMNS} FROM sections WHERE id = ?`).get(id) as
		| SectionRow
		| undefined;
}

export interface UpdateSectionPatch {
	name?: string;
	sort?: string;
}

/** Rename / reorder one section. */
export function updateSection(id: string, patch: UpdateSectionPatch): Section {
	const now = new Date();
	const db = waffleDb();
	let changed = false;
	const updated = withTx(db, () => {
		const existing = sectionRow(id);
		if (existing === undefined) throw new WaffleNotFoundError("section");
		const sets: string[] = [];
		const params: string[] = [];
		if (patch.name !== undefined) {
			const name = patch.name.trim();
			if (name === "") throw new WaffleValidationError("section name must not be empty");
			sets.push("name = ?");
			params.push(name);
		}
		if (patch.sort !== undefined) {
			sets.push("sort = ?");
			params.push(patch.sort);
		}
		if (sets.length === 0) return toSection(existing);
		changed = true;
		db.prepare(`UPDATE sections SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);
		writeActivity({
			now,
			kind: "section.updated",
			entityType: "section",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});
		const row = sectionRow(id);
		if (row === undefined) throw new Error("section update did not persist");
		return toSection(row);
	});
	if (changed) emit("waffle-changed", {});
	return updated;
}

/** Remove one section; its tasks stay (they lose their column, not their
 *  project). */
export function deleteSection(id: string): void {
	const now = new Date();
	const db = waffleDb();
	withTx(db, () => {
		if (sectionRow(id) === undefined) throw new WaffleNotFoundError("section");
		db.prepare("UPDATE tasks SET section_id = NULL, updated_at = ? WHERE section_id = ?").run(
			now.toISOString(),
			id,
		);
		db.prepare("DELETE FROM sections WHERE id = ?").run(id);
		writeActivity({
			now,
			kind: "section.deleted",
			entityType: "section",
			entityId: id,
			payload: {},
		});
	});
	emit("waffle-changed", {});
}

/** One section, if it exists. */
export function getSection(id: string): Section | null {
	const row = sectionRow(id);
	return row === undefined ? null : toSection(row);
}

/** Every section, or one project's columns, in manual order. */
export function listSections(projectId?: string): Section[] {
	const rows =
		projectId === undefined
			? (waffleDb()
					.prepare(`SELECT ${SECTION_COLUMNS} FROM sections ORDER BY sort IS NULL, sort, id`)
					.all() as unknown as SectionRow[])
			: (waffleDb()
					.prepare(
						`SELECT ${SECTION_COLUMNS} FROM sections WHERE project_id = ? ORDER BY sort IS NULL, sort, id`,
					)
					.all(projectId) as unknown as SectionRow[]);
	return rows.map(toSection);
}
