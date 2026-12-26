/**
 * THE CORE PUBLIC API — the only module the shell (app/, components/) may
 * import. Everything exported here is browser-safe: pure logic + types,
 * no node builtins, no fs, no network.
 *
 * Server-side surfaces (chat streaming, store reads) live behind
 * src/server's barrel instead — the import law (eslint.config.mjs):
 *
 *   components/**  →  "@/src/core"        (this barrel, ONLY)
 *   app/**         →  "@/src/core" + "@/src/server"
 *
 * Server-only core modules (core/graph.ts emission/derivation) are pure
 * but need storage ports passed in by a server caller, so they are
 * deliberately NOT re-exported here — the server imports them directly.
 * The storage PORT TYPES are types-only and browser-safe, hence re-exported.
 */

export * from "./contracts.ts";
export * from "./ports.ts";
export * from "./chains.ts";
export * from "./render-settings.ts";

export * from "./question-core.ts";
// The event bus (push architecture, 2026-10-02): vocabulary + emit/subscribe
// for every layer; the browser shell consumes the types + the runtime names
// through this barrel (shell law: pure core via @/src/core only).
export * from "./events.ts";
// clusters.ts (Louvain) is deliberately NOT re-exported: nothing in the
// shell runs community detection — the snapshot carries the partition
// from the server. Keeping it out keeps the heavy clustering deps out of the
// client bundle (verified 2026-09-13: chunks contained it while this
// line existed). Same logic as layout-settle.ts below.
export * from "./layout.ts";
export * from "./plan-tree.ts";
export * from "./phases.ts";
export * from "./pending.ts";
export * from "./prompt-segments.ts";
export * from "./math-delims.ts";
// Wave B (owner-approved 2026-09-26): the native record (LhMessage), the
// and the input-events contract — all
// pure logic, browser-safe.
export * from "./native-messages.ts";
export * from "./compaction.ts";
export * from "./input-events.ts";
// Wave D (owner-approved 2026-09-26): the client view model — the grouping
// canon (one continuous assistant document, step separators) ported from
// the deleted server projection to the client side. Pure, browser-safe.
export * from "./view.ts";
export * from "./tool-parts.ts";
export * from "./answer-presentation.ts";
export * from "./prices.ts";
export * from "./context-usage.ts";
export type { ChatGPTStatus, ChatGPTControlBridge } from "./contracts/chatgpt.ts";
export { NATIVE_SUBSCRIPTIONS } from "./contracts/subscriptions.ts";
export type { NativeSubscriptionProviderId, NativeSubscriptionLogicalId, NativeSubscriptionStatus, NativeSubscriptionSnapshot, NativeSubscriptionScope, NativeSubscriptionControlBridge, SubscriptionInteraction, SubscriptionPrompt } from "./contracts/subscriptions.ts";
export * from "./cost-summary.ts";
export * from "./fuzzy.ts";
// settings.ts + settings-resolution.ts (settings-storage wave, 2026-09-19):
// the user-settings record's shape/sanitizer (pure) and its fully-resolved
// view. Browser-safe — the Wave-4 panel imports these directly.
export * from "./settings.ts";
// graph-deletion.ts (wave 6): the whole module is PURE but storage-port
// driven — the deletion RUNS server-side only. The shell needs exactly one
// two type-only things from it: the ChatDeleteMode union (the delete
// dialog's two-option design + the DELETE query param) and the stats
// shape its success line describes, hence this type-only re-export.
export type { ChatDeleteMode, ChatDeletionStats } from "./graph-deletion.ts";
export * from "./settings-resolution.ts";
export * from "./search.ts"; // search port (search wave, 2026-09-20)
export * from "./session-find.ts";
export * from "./session-navigation.ts";
// WAFFLE M2 (docs/waffle.md #9–#12): derivation-focus walks, the node
// inspector helpers, and the arrange-by-source column layout — pure,
// browser-safe additions consumed by the graph view.
export * from "./derivation.ts";
export * from "./node-inspector.ts";
export * from "./arrange-by-source.ts";
// auth-keys.ts (auth-keys wave, 2026-09-19): the curated key catalog +
// shape rules + masking — pure, browser-safe (the auth page binds to the
// /api/keys routes built on it).
export * from "./auth-keys.ts";
// keyboard.ts: the shortcut registry + binding normalization (pure, browser-safe).
export * from "./keyboard.ts";
export * from "./coverage.ts";
// session-markdown.ts (2026-09-27 engine; first consumer 2026-10-06): the
// ONE session→markdown formatter — the extractor's view and the user-facing
// export share it. Pure, browser-safe.
export * from "./session-markdown.ts";
// WAFFLE FORK (docs/waffle.md #15): the extraction journal — the bounded
// in-memory text feed of what extract/audit/merge is doing right now.
// Pure (ring buffer + the events-bus poke); the /api/extraction-log route
// and the extraction-log panel consume it.
export * from "./extraction-log.ts";

// WAFFLE CORE (segment 06): the record shapes the Waffle UI renders and the
// pure capture parser its preview line is built from. Appended (never
// reordered) so components/ and app/ reach them through the ONE barrel they
// may import. `SearchHit` is deliberately NOT re-exported: ./search.ts
// already owns that name for the web-search port, and a second star export
// would make the barrel ambiguous.
export type {
	Assessment,
	ClassBlock,
	Course,
	Entry,
	EntryKind,
	EntryMedia,
	Label,
	Lecture,
	MediaKind,
	NotificationRow,
	OwnerType,
	PersonalEvent,
	PersonalItem,
	PersonalKind,
	Project,
	ProjectKind,
	Reading,
	RecurrenceMode,
	Reminder,
	ReminderKind,
	SavedView,
	Section,
	Task,
	Term,
} from "./waffle/types.ts";
export type { ParseContext, ParsedCapture, ParsedToken } from "./waffle/nlp.ts";
export { parseCapture } from "./waffle/nlp.ts";


export * from "./waffle/grade.ts";

// WAFFLE CORE (segment 10): the pure task view model — Today's NOW/NEXT
// grouping, the saved-view compiler, the reschedule choices and reminder
// human text. Appended (never reordered), merge=union, so components/ and
// app/ reach it through the ONE barrel they may import.
export * from "./waffle/view-model.ts";

// WAFFLE CORE (segment 15): the search query parser (operators, quoted
// phrases) and the reciprocal-rank fusion the merged mode uses. Appended
// (never reordered), merge=union, so components/ reach them through the ONE
// barrel they may import. `WaffleSearchHit` is the result shape (the bare
// `SearchHit` name stays owned by ./search.ts).
export * from "./waffle/query.ts";
export * from "./waffle/fusion.ts";
// WAFFLE CORE (segment 16): the resurfacing selector — pure, clock-injected,
// deterministic (three old entries by keyword overlap with this week's task
// titles, then by `why`, then by the log). Appended at the END (never
// reordered), merge=union, so components/ reach it through the ONE barrel.
export * from "./waffle/resurface.ts";
// WAFFLE CORE (segment 23, language addendum L5): course material — one
// uploaded file plus its deterministically parsed segments (never a graph
// extraction). Appended at the END (never reordered), merge=union, so
// components/ reach the record shapes through the ONE barrel.
export type {
	IndexOwnerType,
	Material,
	MaterialKind,
	MaterialLanguage,
	MaterialSearchHit,
	MaterialSegment,
	MaterialStatus,
} from "./waffle/types.ts";

// WAFFLE CORE (segment 25, language addendum L8): study-plan extraction — the
// deterministic line reader behind the editable preview. Appended at the END
// (never reordered), merge=union, so `components/` reach `PlanItem` and
// `extractPlan` through the ONE barrel.
export * from "./waffle/study-plan.ts";

// PERSONAL TRACKER (2026-11-05): the pure status/day model for owner-only
// personal items — elapsed ("N days ago") and periodic ("Due in N days").
// Appended at the END (never reordered), merge=union, so `components/` reach
// the status copy and section builder through the ONE barrel.
export * from "./waffle/personal.ts";
