/**
 * THE SERVER-SIDE SURFACE — the only src module (besides the core barrel)
 * that app/ may import. Route handlers and server components come through
 * here; nothing under app/ touches src/store or src/agent directly.
 */

export * from "./chat-handler.ts";
export * from "./events-stream.ts";
export * from "./chats.ts";
export * from "./graph.ts";
export { NotesImportError } from "../agent/subagents/extraction.ts";
export * from "./commit-positions.ts";
export * from "./graph-pins.ts"; // WAFFLE M2: the node pin ledger
export * from "./remote-access.ts"; // WAFFLE M3: the remote-device listener
export * from "./guest.ts"; // GUEST SESSION (2026-11-03): the second process's mode
export * from "./shared-graph.ts"; // GUEST SESSION: the owner-side graph exporter
export * from "./jobs.ts";
export * from "./stores.ts";
export { readRenderSettings, writeRenderSettings } from "../store/render-settings.ts";
// The settings record + prompt overrides (settings-storage wave, 2026-09-19).
// The *Record aliases keep the app/api/settings routes explicit about which
// seam they touch (the raw record, not the chat-section convenience view).
export {
	readSettings as readSettingsRecord,
	writeSettings as writeSettingsRecord,
	settingsStore,
} from "../store/settings.ts";
export { promptOverrides } from "../store/prompt-overrides.ts";
export { isValidSegmentPath } from "../core/prompt-segments.ts";
// The canonical segment discovery/resolution lives in the agent layer
// (composition is an agent concern); the barrel re-exports it for the
// routes — server→agent is the lawful direction (chat-handler precedent).
export { effectivePromptSegments, allSegmentPaths, readPromptOverride } from "../agent/prompt-segments.ts";

// WAFFLE FORK (M1): the import front door's parse stage — uploads become
// structured text + segments BEFORE extraction (PDF slides/pages, pptx,
// docx, html, md). Agent-band module, re-exported for the route.
export { parseSource } from "../agent/subagents/source-parse.ts";
export type { ParsedSegment, ParsedSource } from "../agent/subagents/source-parse.ts";

// The auth/keys composition (auth-keys wave, 2026-09-19): the curated
// key catalog + the env-reflecting store behind GET/PUT/DELETE /api/keys.
// Importing this module runs the idempotent boot fill-gap — every consumer
// keeps its plain process.env reads (that seam is the point).
export * from "./keys.ts";
export * from "./search.ts";
export { authStore } from "../store/auth.ts";
export * from "./settings-body.ts";
export * from "./turn-liveness.ts";
export * from "./turn-runs.ts";
export * from "./dismissal-park.ts";
export * from "./compaction.ts";
export { runPiTurn, piTurnResponse, type PiTurnHandle, type PiTurnSpec } from "./pi/ui-stream.ts";
export * from "./observability.ts";
export * from "./model-catalog.ts";
export { subscriptionControlsResponse, subscriptionBrowserResponse } from "./web-subscription-http.ts";
export { sessionCost } from "./pricing.ts";

// WAFFLE CORE (segment 05): the capture/log store, idempotent writes and the
// one FTS index. Appended (never reordered) so the route handlers under
// app/api/waffle/** can compose them through the barrel, which is the only
// src import app/ is allowed to make (eslint import/no-restricted-paths).
export * from "./waffle/entries.ts";
export * from "./waffle/idempotency.ts";
export * from "./waffle/search-index.ts";

export * from "./waffle/projects.ts";
export * from "./waffle/labels.ts";
export * from "./waffle/views.ts";
export * from "./waffle/tasks.ts";
export * from "./waffle/reminders.ts";

// WAFFLE CORE (segment 07): the attachment store — upload/serve routes
// compose addMedia/listMedia/getMedia/deleteMedia/mediaFilePath through the
// barrel. Appended (never reordered), merge=union.
export * from "./waffle/media.ts";
// WAFFLE CORE (segment 11): the host's ONE timer — `next_fire_at`
// recomputation, the tick that fires due reminders, and the notification
// outbox the phone pulls. Appended (never reordered) like every segment
// before it; the scheduler boots from src/instrumentation.ts.
export * from "./waffle/scheduler.ts";
// Segment 11 · 11.2: the durable notification outbox (fire, pull, ack) and
// the `/schedule` occurrence query the phone pulls.
export * from "./waffle/notifications.ts";
export * from "./waffle/academic.ts";

// WAFFLE CORE (segment 08; cloud wave 2026-11): semantic search and the
// durable ML queue over CLOUD executors — embedding config + calls, OCR via
// the vision slot and speech via Deepgram, plus the job runner. The local
// worker and its provisioning/status surface are gone. Appended (never
// reordered), merge=union.
export * from "./waffle/embeddings.ts";
export * from "./waffle/ml/cloud-embed.ts";
export * from "./waffle/ml/cloud-media.ts";
export * from "./waffle/ml/jobs.ts";
export * from "./waffle/ml/dictation.ts";
// WAFFLE CORE (segment 12): the Google Calendar mirror — service-account
// auth + `gcal_state`, the Waffle calendar, the pure mapping, the push/pull
// sync and the connection settings the Calendar section writes. Appended
// (never reordered), merge=union, like every segment before it.
export * from "./waffle/gcal/auth.ts";
export * from "./waffle/gcal/sync.ts";
export * from "./waffle/gcal/settings.ts";
// WAFFLE CORE (segment 15): search — `searchAll` (keyword / meaning /
// merged) and `groupSearchResults`, the two functions the search route and
// the palette compose. Appended (never reordered), merge=union.
export * from "./waffle/search.ts";

// WAFFLE CORE (segment 16): insights — the week's numbers (read-only) and
// the resurfacing candidate feed, plus the Waffle settings section's write
// seam (the `waffle` section has no generic PUT). Appended at the END (never
// reordered), merge=union, so the routes reach it through the ONE barrel.
export * from "./waffle/insights.ts";

// WAFFLE CORE (segment 23, language addendum L5): course material — upload,
// deterministic parse (the SAME parser as the notes import), segment rows,
// search indexing and delete. Appended at the END (never reordered),
// merge=union, so the material routes reach it through the ONE barrel.
export * from "./waffle/materials.ts";

// WAFFLE CORE (segment 25, language addendum L8): the study-plan import store
// — upload + extract preview, edit one row, confirm into segment 13/09's
// records, delete the upload. Appended at the END (never reordered),
// merge=union, so the routes reach it through the ONE barrel.
export * from "./waffle/study-plan.ts";
// Manual subject groups (owner, 2026-11-03): the tier above topics.
export * from "./waffle/subject-groups.ts";

// PERSONAL TRACKER (2026-11-05): the owner-only personal-item store —
// elapsed/periodic items, append-only check-ins with undo, and the
// denormalised reminder cache. Appended at the END (never reordered),
// merge=union, so the personal routes reach it through the ONE barrel.
export * from "./waffle/personal.ts";
