/**
 * Waffle core — the record shapes (design §7.2, camelCase).
 *
 * These mirror the v1 schema one-to-one and nothing more: the store
 * (src/server/waffle) maps columns to these, the parser and the view
 * models consume them. Pure: no imports, no IO. Timestamps are ISO-8601
 * UTC strings; local decisions are made with an injected timezone (see
 * nlp.ts), never with the host clock or zone.
 *
 * `meta` and `config` are the JSON columns; they are typed as plain
 * records because their keys are per-row extensions, not contracts.
 */

/** What a memory/log entry claims to be (design §7.2 `entries.kind`). */
export type EntryKind = "solution" | "preference" | "note" | "win" | "capture";

/** Who owns an index row / attachment (design §7.3, §7.4). */
export type OwnerType = "entry" | "task" | "course" | "assessment" | "reading" | "lecture";

/**
 * The search index's owner vocabulary (segment 23, language addendum L5):
 * every `OwnerType` plus `material_segment` — one indexed row per parsed
 * segment of a course material. It is a SEPARATE type because a material
 * hit is its own grouped result shape (`MaterialSearchHit`), while
 * `SearchHit.ownerType` stays the six design types that the drawer, the
 * palette and the navigation switch on.
 */
export type IndexOwnerType = OwnerType | "material_segment";

/** A row of the log — the truth of the system (design §8.1). */
export interface Entry {
	id: string;
	kind: EntryKind;
	title: string;
	body: string;
	/** "What did you like about it?" — preferences only. */
	why: string | null;
	collectionId: string | null;
	source: string;
	createdAt: string;
	updatedAt: string;
	archivedAt: string | null;
	pinned: boolean;
	/** Parser snapshot for display + source device. Never load-bearing. */
	meta: Record<string, unknown>;
}

/** Attachment kind (design §7.4 `media.kind`). */
export type MediaKind = "image" | "audio" | "file";

/** One attachment owned by an entry or a task (design §7.4). */
export interface EntryMedia {
	id: string;
	ownerType: OwnerType;
	ownerId: string;
	kind: MediaKind;
	path: string;
	mime: string | null;
	bytes: number | null;
	durationMs: number | null;
	ocrText: string | null;
	transcript: string | null;
	/** "pending" | "running" | "done" | "failed" | "unavailable" | "no_speech"
	 *  — segment 08 owns the vocabulary (`no_speech`: the clip transcribed
	 *  fine but holds no words). */
	ocrState: string;
	createdAt: string;
}

export type RecurrenceMode = "fixed" | "completion";

/** A unit of work, also the actionable view of a capture (design §8.4). */
export interface Task {
	id: string;
	projectId: string | null;
	sectionId: string | null;
	parentId: string | null;
	/** The entry this task was parsed out of, when it came from the capture box. */
	entryId: string | null;
	title: string;
	notes: string;
	dueAt: string | null;
	dueHasTime: boolean;
	dueTimezone: string | null;
	deadlineAt: string | null;
	durationMin: number | null;
	priority: 1 | 2 | 3 | 4;
	recurrenceRule: string | null;
	recurrenceMode: RecurrenceMode | null;
	recurrenceDtstart: string | null;
	completedAt: string | null;
	completedCount: number;
	uncompletable: boolean;
	orderKey: string;
	createdAt: string;
	updatedAt: string;
	archivedAt: string | null;
	meta: Record<string, unknown>;
}

export type ReminderKind = "absolute" | "relative" | "recurring" | "location";

/** A delivery row for a task (design §8.2). `nextFireAt` is denormalised. */
export interface Reminder {
	id: string;
	taskId: string;
	kind: ReminderKind;
	triggerAt: string | null;
	offsetMin: number | null;
	rrule: string | null;
	rruleDtstart: string | null;
	placeLabel: string | null;
	latitude: number | null;
	longitude: number | null;
	radiusM: number | null;
	enabled: boolean;
	nextFireAt: string | null;
	nextFireOccurrence: string | null;
	snoozedUntil: string | null;
	lastFiredAt: string | null;
	fireCount: number;
	createdAt: string;
	updatedAt: string;
}

export type ProjectKind = "project" | "area";

/** A project or area (design §7.2 `projects`). */
export interface Project {
	id: string;
	parentId: string | null;
	kind: ProjectKind;
	name: string;
	color: string | null;
	sort: string | null;
	archivedAt: string | null;
	createdAt: string;
}

/** A board column of one project (design §7.2 `sections`). */
export interface Section {
	id: string;
	projectId: string;
	name: string;
	sort: string | null;
}

/** A label — the schema's `tags` table, named for the UI (design §8.4). */
export interface Label {
	id: string;
	name: string;
	color: string | null;
}

/** A saved task query (design §8.4). */
export interface SavedView {
	id: string;
	name: string;
	surface: string;
	config: Record<string, unknown>;
	sort: string | null;
	pinned: boolean;
}

/** An academic term (design §7.2 `terms`). */
export interface Term {
	id: string;
	name: string;
	startDate: string | null;
	endDate: string | null;
	kind: string | null;
}

/** A course in one term (design §7.2 `courses`; segment 23 adds the
 *  target language — the course's material and teaching language). */
export interface Course {
	id: string;
	termId: string | null;
	code: string;
	title: string;
	instructor: string | null;
	credits: number | null;
	color: string | null;
	notes: string | null;
	/** `ar` | `ms` | `en` | null. Inherited by a new material. Optional so
	 *  pre-23 fixtures and callers keep type-checking. */
	language?: MaterialLanguage | null;
	archivedAt: string | null;
	createdAt: string;
}

/** A weekly class slot (design §7.2 `class_blocks`; weekday 1 = Monday). */
export interface ClassBlock {
	id: string;
	courseId: string;
	weekday: number;
	startMin: number;
	endMin: number;
	room: string | null;
	kind: string | null;
	validFrom: string | null;
	validTo: string | null;
	gcalEventId: string | null;
}

/** A graded item of a course (design §7.2 `assessments`). */
export interface Assessment {
	id: string;
	courseId: string;
	title: string;
	kind: string;
	dueAt: string | null;
	deadlineAt: string | null;
	weightPct: number | null;
	maxScore: number | null;
	score: number | null;
	status: string;
	taskId: string | null;
	notes: string | null;
	createdAt: string;
	updatedAt: string;
}

/** One reading of a course (design §7.2 `readings`). */
export interface Reading {
	id: string;
	courseId: string;
	title: string;
	source: string | null;
	pages: string | null;
	dueAt: string | null;
	status: string;
	entryId: string | null;
}

/** One lecture meeting (design §7.2 `lectures`). */
export interface Lecture {
	id: string;
	courseId: string;
	onDate: string;
	topic: string | null;
	sessionId: string | null;
	sourceId: string | null;
	entryId: string | null;
}

// ---------------------------------------------------------------------------
// Course material (segment 23, language addendum L5)
// ---------------------------------------------------------------------------

/** The language a course/material teaches in. The interface stays English
 *  (L3); this is the target language of the material and the chat. */
export type MaterialLanguage = "ar" | "ms" | "en";

/** What a material is (L5: a file + deterministic segments). */
export type MaterialKind = "book" | "slides" | "notes" | "study_plan";

/** Parse state of one material. `failed` keeps the upload usable — the row
 *  and the original file survive a bad parse so it can be re-parsed. */
export type MaterialStatus = "uploaded" | "parsed" | "failed";

/** One uploaded course material — the file plus its parse bookkeeping. */
export interface Material {
	id: string;
	courseId: string | null;
	kind: MaterialKind;
	title: string;
	language: MaterialLanguage | null;
	/** The uploaded filename, as the learner saw it. */
	originalName: string | null;
	/** Absolute path of the stored original under `data/materials/<id>/`. */
	filePath: string;
	/** Absolute path of the readable `text.md`, once parsed. */
	textPath: string | null;
	bytes: number | null;
	/** Distinct page (or slide) count of the parsed segments. */
	pages: number | null;
	status: MaterialStatus;
	parseError: string | null;
	createdAt: string;
	updatedAt: string;
}

/** One parsed segment of a material — a searchable row with provenance. */
export interface MaterialSegment {
	id: string;
	materialId: string;
	/** 1-based order inside the material. */
	ord: number;
	/** The parsed source's anchor ("p42", "s5", "sec2"). */
	anchor: string;
	/** Human label ("page 42 · LQAD 2002"). */
	label: string;
	page: number | null;
	text: string;
}

/** A delivered notification (design §7.2 `notifications`). */
export interface NotificationRow {
	id: string;
	deviceId: string | null;
	taskId: string | null;
	reminderId: string | null;
	title: string;
	body: string | null;
	fireAt: string;
	deliveredAt: string | null;
	ackedAt: string | null;
	action: string | null;
	/** The personal item this row was fired for, or null (task reminders). */
	personalItemId: string | null;
}

/** One merged search result (design §8.7; segment 15 owns the ranking). */
export interface SearchHit {
	ownerType: OwnerType;
	ownerId: string;
	title: string;
	/** Highlightable excerpt around the match. */
	snippet: string;
	/** Fusion score — higher ranks first. */
	score: number;
	/** Entry kind / task state / course code, when the owner has one. */
	kind: string | null;
	/** ISO-8601 UTC, for the recency boost. */
	updatedAt: string | null;
}

/**
 * ONE search result per course material (segment 23, tasks 23.4/23.6): the
 * segment rows it matched are folded into the best anchor, so a 300-page
 * book never floods the results with raw segments. `matchCount` is the
 * number of segments that matched (the "page 42 · 3 matches" count).
 */
export interface MaterialSearchHit {
	/** Stable grouping id: `material_segment:<materialId>`. */
	id: string;
	materialId: string;
	materialTitle: string;
	courseId: string | null;
	/** book | slides | notes | study_plan. */
	kind: string;
	language: MaterialLanguage | null;
	/** The best-matching segment's anchor ("p42") and human label. */
	anchor: string;
	label: string;
	/** Highlightable excerpt of the best-matching segment's text. */
	snippet: string;
	/** Fusion/ranking score — higher ranks first. */
	score: number;
	matchCount: number;
	updatedAt: string | null;
}

// ---------------------------------------------------------------------------
// Personal tracker (owner-only; does not touch the task engine)
// ---------------------------------------------------------------------------

/** An elapsed item counts days since the last check-in; a periodic item
 *  repeats every `intervalDays` and has a due day. */
export type PersonalKind = "elapsed" | "periodic";

/** One owner-only personal item (elapsed or periodic). */
export interface PersonalItem {
	id: string;
	name: string;
	note: string;
	kind: PersonalKind;
	/** Periodic only, 1..3650; null for an elapsed item. */
	intervalDays: number | null;
	remind: boolean;
	/** 0..23, local. The hour the due-day reminder fires. */
	remindHour: number;
	/** ISO instant of the latest check-in. */
	lastDoneAt: string | null;
	doneCount: number;
	/** Denormalised fire instant; null = nothing armed. */
	nextRemindAt: string | null;
	archivedAt: string | null;
	createdAt: string;
	updatedAt: string;
}

/** One check-in event of a personal item (append-only; undoable). */
export interface PersonalEvent {
	id: string;
	itemId: string;
	doneAt: string;
	note: string | null;
	deviceId: string | null;
	createdAt: string;
}
