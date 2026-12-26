/**
 * LABELS (segment 09, task 09.1, design §7.2 `tags`, §8.4).
 *
 * The schema's `tags` table is the label vocabulary the UI and the parser
 * use; this module is its only writer. Uniqueness is BY LOWERCASE NAME
 * (design "labels are unique by name", brief 09.1): `Work` and `work` are
 * the same label, and a rename must not collide either. The stored `name`
 * keeps the caller's casing for display.
 *
 * Colour is optional and must be a hex string (`#f5b841`); the UI's three
 * user-selectable colours are a UI concern, not a store one.
 *
 * Every mutation writes one `activity` row and emits one `waffle-changed`;
 * writes accept an optional `idempotencyKey` exactly like the other stores.
 */

import { emit } from "../../core/events.ts";
import { isHexColor } from "../../core/settings.ts";
import { newId } from "../../core/waffle/ids.ts";
import type { Label } from "../../core/waffle/types.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import { WaffleNotFoundError, WaffleValidationError } from "./entries.ts";
import { applyIdempotent, requestFingerprint } from "./idempotency.ts";

interface LabelRow {
	id: string;
	name: string;
	color: string | null;
}

const LABEL_COLUMNS = "id, name, color";

function toLabel(row: LabelRow): Label {
	return { id: row.id, name: row.name, color: row.color };
}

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

function labelRow(id: string): LabelRow | undefined {
	return waffleDb().prepare(`SELECT ${LABEL_COLUMNS} FROM tags WHERE id = ?`).get(id) as
		| LabelRow
		| undefined;
}

/** The id of an existing label whose lowercase name matches, if any. */
function idWithName(name: string, exceptId?: string): string | null {
	const row = waffleDb()
		.prepare("SELECT id FROM tags WHERE lower(name) = lower(?) AND id IS NOT ?")
		.get(name, exceptId ?? null) as { id: string } | undefined;
	return row?.id ?? null;
}

function normalizedName(raw: string): string {
	const name = raw.trim();
	if (name === "") throw new WaffleValidationError("label name must not be empty");
	return name;
}

function normalizedColor(raw: string | null | undefined): string | null {
	if (raw === null || raw === undefined) return null;
	if (!isHexColor(raw)) throw new WaffleValidationError("color must be a hex colour such as #f5b841");
	return raw;
}

export interface CreateLabelInput {
	name: string;
	color?: string | null;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

/** Create one label; a lowercase twin already existing is a 400. */
export function createLabel(input: CreateLabelInput): Label {
	const name = normalizedName(input.name);
	const color = normalizedColor(input.color);
	const now = input.now ?? new Date();
	const db = waffleDb();
	let changed = false;
	const label = runWrite(
		input.idempotencyKey,
		input.deviceId ?? null,
		requestFingerprint({ name, color }),
		() => {
			if (idWithName(name) !== null) {
				throw new WaffleValidationError(`label "${name}" already exists`);
			}
			// The column's UNIQUE is case-SENSITIVE; store the display casing and
			// enforce the lowercase rule above (SQLite `lower()` is ASCII, which
			// is the vocabulary the parser matches).
			const id = newId(now.getTime());
			db.prepare(`INSERT INTO tags (${LABEL_COLUMNS}) VALUES (?, ?, ?)`).run(id, name, color);
			writeActivity({
				now,
				kind: "label.created",
				entityType: "label",
				entityId: id,
				payload: { name },
			});
			changed = true;
			const row = labelRow(id);
			if (row === undefined) throw new Error("label insert did not persist");
			return toLabel(row);
		},
	);
	if (changed) emit("waffle-changed", {});
	return label;
}

export interface UpdateLabelPatch {
	name?: string;
	color?: string | null;
}

/** Rename / recolour a label; the lowercase uniqueness still holds. */
export function updateLabel(id: string, patch: UpdateLabelPatch): Label {
	const now = new Date();
	const db = waffleDb();
	let changed = false;
	const updated = withTx(db, () => {
		const existing = labelRow(id);
		if (existing === undefined) throw new WaffleNotFoundError("label");
		const sets: string[] = [];
		const params: (string | null)[] = [];
		if (patch.name !== undefined) {
			const name = normalizedName(patch.name);
			if (idWithName(name, id) !== null) {
				throw new WaffleValidationError(`label "${name}" already exists`);
			}
			sets.push("name = ?");
			params.push(name);
		}
		if (patch.color !== undefined) {
			sets.push("color = ?");
			params.push(normalizedColor(patch.color));
		}
		if (sets.length === 0) return toLabel(existing);
		changed = true;
		db.prepare(`UPDATE tags SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);
		writeActivity({
			now,
			kind: "label.updated",
			entityType: "label",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});
		const row = labelRow(id);
		if (row === undefined) throw new Error("label update did not persist");
		return toLabel(row);
	});
	if (changed) emit("waffle-changed", {});
	return updated;
}

/** Remove a label everywhere it is attached. */
export function deleteLabel(id: string): void {
	const now = new Date();
	const db = waffleDb();
	withTx(db, () => {
		if (labelRow(id) === undefined) throw new WaffleNotFoundError("label");
		db.prepare("DELETE FROM entry_tags WHERE tag_id = ?").run(id);
		db.prepare("DELETE FROM task_tags WHERE tag_id = ?").run(id);
		db.prepare("DELETE FROM tags WHERE id = ?").run(id);
		writeActivity({ now, kind: "label.deleted", entityType: "label", entityId: id, payload: {} });
	});
	emit("waffle-changed", {});
}

/** One label, if it exists. */
export function getLabel(id: string): Label | null {
	const row = labelRow(id);
	return row === undefined ? null : toLabel(row);
}

/** The whole vocabulary, ordered by display name. */
export function listLabels(): Label[] {
	const rows = waffleDb()
		.prepare(`SELECT ${LABEL_COLUMNS} FROM tags ORDER BY name COLLATE NOCASE, id`)
		.all() as unknown as LabelRow[];
	return rows.map(toLabel);
}
