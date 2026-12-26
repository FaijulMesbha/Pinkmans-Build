/**
 * SAVED VIEWS (segment 09, task 09.1, design §7.2 `saved_views`, §8.4).
 *
 * A saved view is a name, a surface (`tasks` | `entries`), an opaque JSON
 * filter config, a manual `sort` key and a `pinned` flag. The config is
 * stored as opaque JSON here and validated by the pure view compiler in
 * segment 10's view model — this module must not grow an opinion about it.
 *
 * PINNED ORDER IS STABLE: pinned views are ordered by their `sort` key,
 * created by appending (`orderKey(last, null)`), then by id. `updateView`
 * accepts an additive `beforeId` so the sidebar's "reorder" gesture can
 * rewrite the key without a separate route.
 *
 * Every mutation writes one `activity` row and emits one `waffle-changed`;
 * writes accept an optional `idempotencyKey`.
 */

import { emit } from "../../core/events.ts";
import { newId, orderKey } from "../../core/waffle/ids.ts";
import type { SavedView } from "../../core/waffle/types.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import { WaffleNotFoundError, WaffleValidationError } from "./entries.ts";
import { applyIdempotent, requestFingerprint } from "./idempotency.ts";

/** The two surfaces a saved view may filter (brief 09.1). */
export const VIEW_SURFACES = ["tasks", "entries"] as const;
export type ViewSurface = (typeof VIEW_SURFACES)[number];

interface ViewRow {
	id: string;
	name: string;
	surface: string;
	config: string;
	sort: string | null;
	pinned: number;
}

const VIEW_COLUMNS = "id, name, surface, config, sort, pinned";

function jsonRecord(raw: string): Record<string, unknown> {
	try {
		const parsed = JSON.parse(raw) as unknown;
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function toView(row: ViewRow): SavedView {
	return {
		id: row.id,
		name: row.name,
		surface: row.surface,
		config: jsonRecord(row.config),
		sort: row.sort,
		pinned: row.pinned !== 0,
	};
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

function viewRow(id: string): ViewRow | undefined {
	return waffleDb().prepare(`SELECT ${VIEW_COLUMNS} FROM saved_views WHERE id = ?`).get(id) as
		| ViewRow
		| undefined;
}

function normalizedName(raw: string): string {
	const name = raw.trim();
	if (name === "") throw new WaffleValidationError("view name must not be empty");
	return name;
}

function normalizedSurface(raw: string): ViewSurface {
	if (raw !== "tasks" && raw !== "entries") {
		throw new WaffleValidationError('surface must be "tasks" or "entries"');
	}
	return raw;
}

function normalizedConfig(raw: Record<string, unknown> | undefined): Record<string, unknown> {
	if (raw === undefined) return {};
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
		throw new WaffleValidationError("config must be a JSON object");
	}
	return raw;
}

function lastPinnedSort(): string | null {
	const row = waffleDb()
		.prepare("SELECT sort FROM saved_views WHERE pinned = 1 AND sort IS NOT NULL ORDER BY sort DESC LIMIT 1")
		.get() as { sort: string } | undefined;
	return row?.sort ?? null;
}

export interface CreateViewInput {
	name: string;
	surface: string;
	config?: Record<string, unknown>;
	pinned?: boolean;
	sort?: string;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

/** Create one saved view; pinned views append to the sidebar order. */
export function createView(input: CreateViewInput): SavedView {
	const name = normalizedName(input.name);
	const surface = normalizedSurface(input.surface);
	const config = normalizedConfig(input.config);
	const pinned = input.pinned === true;
	const now = input.now ?? new Date();
	const db = waffleDb();
	let changed = false;
	const view = runWrite(
		input.idempotencyKey,
		input.deviceId ?? null,
		requestFingerprint({ name, surface, config, pinned, sort: input.sort ?? null }),
		() => {
			const sort = input.sort ?? (pinned ? orderKey(lastPinnedSort(), null) : null);
			const id = newId(now.getTime());
			db.prepare(`INSERT INTO saved_views (${VIEW_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)`).run(
				id,
				name,
				surface,
				JSON.stringify(config),
				sort,
				pinned ? 1 : 0,
			);
			writeActivity({
				now,
				kind: "view.created",
				entityType: "saved_view",
				entityId: id,
				payload: { name, surface, pinned },
			});
			changed = true;
			const row = viewRow(id);
			if (row === undefined) throw new Error("view insert did not persist");
			return toView(row);
		},
	);
	if (changed) emit("waffle-changed", {});
	return view;
}

export interface UpdateViewPatch {
	name?: string;
	surface?: string;
	config?: Record<string, unknown>;
	pinned?: boolean;
	sort?: string;
	/** Additive: place this pinned view immediately before another pinned view. */
	beforeId?: string | null;
}

/** Patch a view; `beforeId` rewrites the pinned order key. */
export function updateView(id: string, patch: UpdateViewPatch): SavedView {
	const now = new Date();
	const db = waffleDb();
	let changed = false;
	const updated = withTx(db, () => {
		const existing = viewRow(id);
		if (existing === undefined) throw new WaffleNotFoundError("view");
		const sets: string[] = [];
		const params: (string | number | null)[] = [];
		if (patch.name !== undefined) {
			sets.push("name = ?");
			params.push(normalizedName(patch.name));
		}
		if (patch.surface !== undefined) {
			sets.push("surface = ?");
			params.push(normalizedSurface(patch.surface));
		}
		if (patch.config !== undefined) {
			sets.push("config = ?");
			params.push(JSON.stringify(normalizedConfig(patch.config)));
		}
		const pinned = patch.pinned ?? (existing.pinned !== 0);
		if (patch.pinned !== undefined) {
			sets.push("pinned = ?");
			params.push(patch.pinned ? 1 : 0);
		}
		if (patch.sort !== undefined) {
			sets.push("sort = ?");
			params.push(patch.sort);
		}
		if (patch.beforeId !== undefined && patch.beforeId !== null) {
			if (!pinned) {
				throw new WaffleValidationError("only a pinned view can be reordered");
			}
			const before = viewRow(patch.beforeId);
			if (before === undefined) throw new WaffleNotFoundError("view");
			if (before.pinned === 0) {
				throw new WaffleValidationError("a pinned view is ordered before another pinned view");
			}
			const previous = db
				.prepare(
					"SELECT sort FROM saved_views WHERE pinned = 1 AND id NOT IN (?, ?) AND sort IS NOT NULL AND sort < ? ORDER BY sort DESC LIMIT 1",
				)
				.get(id, before.id, before.sort ?? "") as { sort: string } | undefined;
			sets.push("sort = ?");
			params.push(orderKey(previous?.sort ?? null, before.sort ?? null));
			if (patch.pinned === undefined) {
				sets.push("pinned = 1");
			}
		}
		if (sets.length === 0) return toView(existing);
		changed = true;
		db.prepare(`UPDATE saved_views SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);
		writeActivity({
			now,
			kind: "view.updated",
			entityType: "saved_view",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});
		const row = viewRow(id);
		if (row === undefined) throw new Error("view update did not persist");
		return toView(row);
	});
	if (changed) emit("waffle-changed", {});
	return updated;
}

/** Remove a saved view (a view holds no data of its own). */
export function deleteView(id: string): void {
	const now = new Date();
	const db = waffleDb();
	withTx(db, () => {
		if (viewRow(id) === undefined) throw new WaffleNotFoundError("view");
		db.prepare("DELETE FROM saved_views WHERE id = ?").run(id);
		writeActivity({ now, kind: "view.deleted", entityType: "saved_view", entityId: id, payload: {} });
	});
	emit("waffle-changed", {});
}

/** One view, if it exists. */
export function getView(id: string): SavedView | null {
	const row = viewRow(id);
	return row === undefined ? null : toView(row);
}

export interface ListViewsQuery {
	surface?: string;
	pinned?: boolean;
}

/** Pinned views first (manual order), then the rest by creation id. */
export function listViews(q: ListViewsQuery = {}): SavedView[] {
	const where: string[] = [];
	const params: (string | number)[] = [];
	if (q.surface !== undefined) {
		where.push("surface = ?");
		params.push(normalizedSurface(q.surface));
	}
	if (q.pinned !== undefined) {
		where.push("pinned = ?");
		params.push(q.pinned ? 1 : 0);
	}
	const rows = waffleDb()
		.prepare(
			`SELECT ${VIEW_COLUMNS} FROM saved_views ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY pinned DESC, sort IS NULL, sort, id`,
		)
		.all(...params) as unknown as ViewRow[];
	return rows.map(toView);
}
