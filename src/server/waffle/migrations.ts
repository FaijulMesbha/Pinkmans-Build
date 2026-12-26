/**
 * WAFFLE CORE schema migrations (segment 02, design §7.1).
 *
 * Forward-only, numbered. The SQL lives HERE, in TypeScript template
 * strings, not in loose `.sql` files: the Next standalone build would not
 * carry loose files reliably and the repo's runtime is bundled. One entry
 * per version, applied in order inside a single transaction by
 * `migrate()` (src/server/waffle/db.ts), which records the version in
 * `schema_migrations`.
 *
 * `SCHEMA_VERSION` is the version this build writes at rest. Version 1 is
 * the whole design §7.2 schema; every later wave that needs DDL adds the
 * next entry here — never edits an applied one.
 */

export interface WaffleMigration {
	/** Strictly increasing, starting at 1. */
	version: number;
	/** One or more SQL statements, executed with `exec` (no parameters). */
	sql: string;
}

/** Version 1: the design §7.2 schema, verbatim, plus its indexes. */
const V1_SQL = `
-- ── the log ────────────────────────────────────────────────────────────────
CREATE TABLE entries (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL,          -- solution|preference|note|win|capture
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  why TEXT,                                          -- "what did you like about it?"
  collection_id TEXT, source TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT,
  pinned INTEGER NOT NULL DEFAULT 0, meta TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE collections (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort TEXT, created_at TEXT NOT NULL);
CREATE TABLE media (
  id TEXT PRIMARY KEY, owner_type TEXT NOT NULL, owner_id TEXT NOT NULL,  -- entry|task
  kind TEXT NOT NULL,                                                    -- image|audio|file
  path TEXT NOT NULL, mime TEXT, bytes INTEGER, duration_ms INTEGER,
  ocr_text TEXT, transcript TEXT, ocr_state TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
CREATE TABLE entry_links (from_entry_id TEXT, to_entry_id TEXT, relation TEXT, created_at TEXT,
                          PRIMARY KEY (from_entry_id, to_entry_id, relation));
CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, color TEXT);
CREATE TABLE entry_tags (entry_id TEXT, tag_id TEXT, PRIMARY KEY (entry_id, tag_id));

-- search: ONE store-maintained external-content index over every searchable object
CREATE TABLE search_index (
  rowid INTEGER PRIMARY KEY,
  owner_type TEXT NOT NULL,      -- entry|task|course|assessment|reading|lecture
  owner_id TEXT NOT NULL,
  title TEXT, body TEXT, extra TEXT,
  UNIQUE (owner_type, owner_id)
);
CREATE VIRTUAL TABLE search_fts USING fts5(
  title, body, extra, content='search_index', content_rowid='rowid',
  tokenize="unicode61 remove_diacritics 0", prefix='2 3'
);

-- ── tasks ──────────────────────────────────────────────────────────────────
CREATE TABLE projects (
  id TEXT PRIMARY KEY, parent_id TEXT, kind TEXT NOT NULL DEFAULT 'project', -- project|area
  name TEXT NOT NULL, color TEXT, sort TEXT, archived_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE sections (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, sort TEXT);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT, section_id TEXT, parent_id TEXT, entry_id TEXT,
  title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
  due_at TEXT, due_has_time INTEGER NOT NULL DEFAULT 0, due_timezone TEXT,
  deadline_at TEXT, duration_min INTEGER,
  priority INTEGER NOT NULL DEFAULT 4 CHECK (priority BETWEEN 1 AND 4),
  recurrence_rule TEXT, recurrence_mode TEXT,             -- NULL|fixed|completion
  recurrence_dtstart TEXT,
  completed_at TEXT, completed_count INTEGER NOT NULL DEFAULT 0,
  uncompletable INTEGER NOT NULL DEFAULT 0,
  order_key TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  archived_at TEXT, meta TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE reminders (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
  kind TEXT NOT NULL,                                     -- absolute|relative|recurring|location
  trigger_at TEXT, offset_min INTEGER, rrule TEXT, rrule_dtstart TEXT,
  place_label TEXT, latitude REAL, longitude REAL, radius_m INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_fire_at TEXT, next_fire_occurrence TEXT,           -- denormalised, see §8.2
  snoozed_until TEXT, last_fired_at TEXT, fire_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE task_completions (id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                               occurrence_at TEXT, completed_at TEXT NOT NULL, device_id TEXT);
CREATE TABLE task_tags (task_id TEXT, tag_id TEXT, PRIMARY KEY (task_id, tag_id));
CREATE TABLE activity (id TEXT PRIMARY KEY, at TEXT NOT NULL, device_id TEXT,
                       kind TEXT NOT NULL, entity_type TEXT, entity_id TEXT, payload TEXT);
CREATE TABLE saved_views (id TEXT PRIMARY KEY, name TEXT NOT NULL, surface TEXT NOT NULL,
                          config TEXT NOT NULL DEFAULT '{}', sort TEXT,
                          pinned INTEGER NOT NULL DEFAULT 0);

-- ── academic ───────────────────────────────────────────────────────────────
CREATE TABLE terms (id TEXT PRIMARY KEY, name TEXT NOT NULL, start_date TEXT, end_date TEXT, kind TEXT);
CREATE TABLE courses (id TEXT PRIMARY KEY, term_id TEXT, code TEXT NOT NULL, title TEXT NOT NULL,
                      instructor TEXT, credits REAL, color TEXT, notes TEXT, archived_at TEXT,
                      created_at TEXT NOT NULL);
CREATE TABLE class_blocks (id TEXT PRIMARY KEY, course_id TEXT NOT NULL,
                           weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
                           start_min INTEGER NOT NULL, end_min INTEGER NOT NULL,
                           room TEXT, kind TEXT, valid_from TEXT, valid_to TEXT, gcal_event_id TEXT);
CREATE TABLE assessments (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, title TEXT NOT NULL,
                          kind TEXT NOT NULL, due_at TEXT, deadline_at TEXT,
                          weight_pct REAL, max_score REAL, score REAL,
                          status TEXT NOT NULL DEFAULT 'open', task_id TEXT, notes TEXT,
                          created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE readings (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, title TEXT NOT NULL,
                       source TEXT, pages TEXT, due_at TEXT,
                       status TEXT NOT NULL DEFAULT 'unread', entry_id TEXT);
CREATE TABLE lectures (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, on_date TEXT NOT NULL,
                       topic TEXT, session_id TEXT, source_id TEXT, entry_id TEXT);

-- ── machine-learning + calendar + delivery ─────────────────────────────────
CREATE TABLE embeddings (
  owner_type TEXT NOT NULL, owner_id TEXT NOT NULL, model TEXT NOT NULL,
  dim INTEGER NOT NULL, vec BLOB NOT NULL, text_hash TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_type, owner_id, model)
);
CREATE TABLE ml_jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner_type TEXT, owner_id TEXT,
                      state TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
                      last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE model_state (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE gcal_state (id INTEGER PRIMARY KEY CHECK (id = 1), calendar_id TEXT,
                         sync_token TEXT, last_full_sync_at TEXT, last_poll_at TEXT,
                         status TEXT NOT NULL DEFAULT 'disconnected', error TEXT);
CREATE TABLE gcal_events (event_id TEXT PRIMARY KEY, calendar_id TEXT NOT NULL, task_id TEXT,
                          etag TEXT, updated TEXT, status TEXT, summary TEXT,
                          start_at TEXT, end_at TEXT, all_day INTEGER, raw TEXT);
CREATE TABLE notifications (id TEXT PRIMARY KEY, device_id TEXT, task_id TEXT, reminder_id TEXT,
                            title TEXT NOT NULL, body TEXT, fire_at TEXT NOT NULL,
                            delivered_at TEXT, acked_at TEXT, action TEXT);
CREATE TABLE client_ops (idempotency_key TEXT PRIMARY KEY, device_id TEXT,
                         applied_at TEXT NOT NULL, result TEXT);
CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT);

-- ── indexes (design §7.2) ──────────────────────────────────────────────────
CREATE INDEX idx_tasks_completed_due ON tasks (completed_at, due_at);
CREATE INDEX idx_tasks_project_section_order ON tasks (project_id, section_id, order_key);
CREATE INDEX idx_tasks_parent ON tasks (parent_id);
CREATE INDEX idx_reminders_next_fire ON reminders (next_fire_at) WHERE enabled = 1;
CREATE INDEX idx_reminders_task ON reminders (task_id);
CREATE INDEX idx_entries_created ON entries (created_at DESC);
CREATE INDEX idx_entries_kind ON entries (kind);
CREATE INDEX idx_media_owner ON media (owner_type, owner_id);
CREATE INDEX idx_assessments_course_due ON assessments (course_id, due_at);
CREATE INDEX idx_class_blocks_course ON class_blocks (course_id);
CREATE INDEX idx_ml_jobs_state_created ON ml_jobs (state, created_at);
CREATE INDEX idx_notifications_device_fire ON notifications (device_id, fire_at);
`;

/**
 * Version 2 (segment 23, language addendum L5): course material is a file
 * plus deterministic segments — NEVER a graph extraction. `materials` holds
 * the upload and its parse state; `material_segments` holds the parsed text
 * one row per segment (a 300-page book is thousands of rows, never one
 * blob); `courses.language` is the target language (`ar`|`ms`|`en`|NULL)
 * that a new material inherits. Both tables are additive — migration 1 is
 * untouched, and every v1 row survives.
 */
const V2_SQL = `
ALTER TABLE courses ADD COLUMN language TEXT;            -- 'ar' | 'ms' | 'en' | NULL
CREATE TABLE materials (
  id TEXT PRIMARY KEY, course_id TEXT, kind TEXT NOT NULL,   -- book|slides|notes|study_plan
  title TEXT NOT NULL, language TEXT, original_name TEXT, file_path TEXT NOT NULL,
  text_path TEXT, bytes INTEGER, pages INTEGER,
  status TEXT NOT NULL DEFAULT 'uploaded',                   -- uploaded|parsed|failed
  parse_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE material_segments (
  id TEXT PRIMARY KEY, material_id TEXT NOT NULL, ord INTEGER NOT NULL,
  anchor TEXT NOT NULL, label TEXT NOT NULL, page INTEGER, text TEXT NOT NULL
);
CREATE INDEX materials_course ON materials(course_id, created_at);
CREATE INDEX material_segments_material ON material_segments(material_id, ord);
`;

/**
 * Version 3 (segment 25, language addendum L8): the study-plan preview.
 * One row per extracted line; `created_entity_id` is the assessment, reading
 * or task the owner confirmed it into, so a second confirm skips it instead
 * of duplicating. The uploaded file itself stays a `materials` row with
 * `kind = 'study_plan'` (migration 2) and its segments feed the extractor.
 */
const V3_SQL = `
CREATE TABLE study_plan_items (
  id TEXT PRIMARY KEY, material_id TEXT NOT NULL, kind TEXT NOT NULL,
  title TEXT NOT NULL, due_at TEXT, week INTEGER, weight_pct REAL, max_score REAL,
  assessment_kind TEXT, source_anchor TEXT, confidence TEXT NOT NULL,
  created_entity_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX study_plan_items_material ON study_plan_items(material_id);
`;

/**
 * Version 4 (Personal tracker): owner-only "personal items" tracked with two
 * kinds — `elapsed` ("N days since the last check-in") and `periodic`
 * ("due in N days", one reminder on the due day at a per-item hour).
 *
 * These are SEPARATE tables on purpose. A personal item is not a task: it has
 * no project, no completion, no board order, and putting it in `tasks` would
 * leak it into Today/Tasks (design §8.3: those views read the task table).
 * Completion semantics differ too — a check-in is an append-only event that
 * the owner can undo, never a `completed_at` stamp.
 *
 * `next_remind_at` is a DENORMALISED CACHE, like `reminders.next_fire_at`:
 * the store recomputes it on every write that could move the due day, and
 * the scheduler only polls the column. `last_reminded_for` holds the local
 * due-day key of the cycle that already fired its reminder, so editing an
 * item after the alarm cannot re-announce the same cycle.
 */
const V4_SQL = `
CREATE TABLE personal_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('elapsed','periodic')),
  interval_days INTEGER CHECK (interval_days IS NULL OR interval_days BETWEEN 1 AND 3650),
  remind INTEGER NOT NULL DEFAULT 1,
  remind_hour INTEGER NOT NULL DEFAULT 9 CHECK (remind_hour BETWEEN 0 AND 23),
  last_done_at TEXT,
  next_remind_at TEXT,
  last_reminded_for TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE personal_events (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  done_at TEXT NOT NULL,
  note TEXT,
  device_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_personal_items_active ON personal_items (archived_at, created_at);
CREATE INDEX idx_personal_items_remind ON personal_items (next_remind_at)
  WHERE archived_at IS NULL AND next_remind_at IS NOT NULL;
CREATE INDEX idx_personal_events_item ON personal_events (item_id, done_at DESC);
ALTER TABLE notifications ADD COLUMN personal_item_id TEXT;
CREATE INDEX idx_notifications_personal ON notifications (personal_item_id)
  WHERE personal_item_id IS NOT NULL;
`;

/** Applied oldest-first. Must stay sorted by version and never be reordered. */
export const MIGRATIONS: readonly WaffleMigration[] = [
	{ version: 1, sql: V1_SQL },
	{ version: 2, sql: V2_SQL },
	{ version: 3, sql: V3_SQL },
	{ version: 4, sql: V4_SQL },
];

/** The schema version this build understands. */
export const SCHEMA_VERSION = 4;
