/**
 * THE USER SETTINGS RECORD's shape + sanitizer (settings-storage wave,
 * 2026-09-19): one versioned, DELTA-shaped record at the data-dir seam
 * (config.SETTINGS_FILE) holding every non-secret product preference.
 *
 * DELTA SEMANTICS (owner decision, 2026-09-19): the record stores EXPLICIT
 * user choices only — ABSENT keys resolve to the factory defaults compiled
 * into this module (FACTORY_SETTINGS). MODELS are the exception (owner,
 * 2026-09-22 — BYOK all the way down): no factory pins exist, so an absent
 * model key resolves to EMPTY and the per-need gates refuse honestly. A
 * software update that ADDS a knob (new
 * tool, new role, new appearance field) therefore needs no migration: old
 * records simply lack the new keys. `version` is a PRIVATE schema counter
 * for BREAKING shape changes only (field renamed / meaning changed) —
 * unrelated to the app release version. Migrations live in the adapter
 * (src/store/settings.ts), not here.
 *
 * Sanitizer contract (mirrors render-settings.ts discipline): whatever
 * arrives from disk or the network passes through sanitizeUserSettings
 * before use — never trusted raw. Strict on known fields, PRESERVES
 * unknown keys verbatim (a newer record must never be destroyed by an
 * older app reading it). Invalid known values degrade gracefully:
 * out-of-range numbers CLAMP, wrong-typed/invalid fields DROP (resolve to
 * factory default), never throw.
 *
 * Browser-safe: pure logic + types only, no node imports. The resolved
 * (fully concrete) view lives in settings-resolution.ts.
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { AUTH_PROVIDER_KEYS } from "./auth-keys.ts";
import type { ModelRole } from "../../config.ts";
import type { ChatSettings } from "./contracts/chat.ts";
import type { SearchEngineId } from "./search.ts";

/** The schema version this code understands. Bump ONLY for breaking shape
 *  changes (a field renamed/meaning changed); pure additions never bump. */
export const CURRENT_SETTINGS_VERSION = 1;

/** The background-agent roles whose models the Agent settings expose.
 *  The conversation pair (prober/teacher) stays out — chat-controlled via
 *  the strong slot (one controller, the model picker). Tests pin the set. */
export const BACKGROUND_MODEL_ROLES = [
	"researcher",
	"demoBuilder",
	"visualMaker",
	"extractor",
	"auditor",
] as const;

export type BackgroundModelRole = (typeof BACKGROUND_MODEL_ROLES)[number];

/** A per-role model/thinking override — every field independent (absent
 *  field = that aspect falls back to config.ts's pin for the role). */
export interface RoleModelOverride {
	/** The model swap: both coordinates or neither (mirrors ChatSettings.model). */
	model?: { provider: string; id: string };
	/** The thinking budget swap. */
	thinkingLevel?: ThinkingLevel;
}

// ─── Model slots (model slots wave, 2026-09-20) ──────────────────────────────

/** The capability tiers a user can pin models into (owner-settled mapping):
 *  strong = prober + teacher (also the per-session default-teacher
 *  starting point); cheap = researcher, demo-builder, extractor, auditor,
; vision = visual-maker + pdf-reader. Resolution per role:
 *  ROLE OVERRIDE → slot → factory pin. */
export const MODEL_SLOTS = ["strong", "cheap", "vision"] as const;
export type ModelSlotName = (typeof MODEL_SLOTS)[number];

/** The DEFAULT thinking level for UNSET levels only (owner, 2026-09-22):
 *  a slot/override/chat that names a model but no thinking level resolves
 *  to the FIRST entry in this order that the model supports
 *  (getSupportedThinkingLevels); a non-reasoning model resolves "off"
 *  regardless (pi reports exactly ["off"]). EXPLICITLY set levels never
 *  consult this list — they clamp nearest via pi's native
 *  clampThinkingLevel on model switches.
 *
 *  Client surface (interlude, 2026-09-22): this constant lives in the CORE
 *  BARREL — the UI imports it to auto-populate a thinking level on a FRESH
 *  model pick (one source of truth, AUTH_KEYS precedent; per-model
 *  supportedLevels already reach the client via the catalog). The ordering
 *  has NO other client role: legacy unset records keep the runtime
 *  defaultThinkingLevel fallback at engine build. */
export const DEFAULT_THINKING_ORDER = [
	"medium",
	"low",
	"high",
	"minimal",
	"xhigh",
	"max",
] as const satisfies readonly ThinkingLevel[];

/** The machine-readable NOT-CONFIGURED refusal envelope (owner, 2026-09-22):
 *  every per-need gate — the turn gate in chat-handler, a job spawn, a
 *  notes import — refuses with this exact shape. HTTP callers get 503 +
 *  this JSON; in-band consumers (the job record's error field) carry the
 *  human `error` line. `missing` names the slot TIER(S) the refused
 *  action needs and found unset. */
export const MODELS_NOT_CONFIGURED_CODE = "models_not_configured" as const;
export interface ModelsNotConfigured {
	/** Human-readable — safe to render as-is. */
	error: string;
	/** The machine discriminator the client switches on. */
	code: typeof MODELS_NOT_CONFIGURED_CODE;
	/** Which slot tiers the refused action needs ("strong" | "cheap" | "vision"). */
	missing: ModelSlotName[];
}
export function modelsNotConfigured(missing: ModelSlotName[]): ModelsNotConfigured {
	return {
		error: "No model configured — set up your models first",
		code: MODELS_NOT_CONFIGURED_CODE,
		missing,
	};
}

/** The refusal error text (BYOK, 2026-09-22): job/turn surfaces compose the
 *  record wording around this prefix; UI consumers detect refused work by
 *  it (info tone, not scary-error) — the envelope's home module owns the
 *  string so the writer and the matcher can never drift. */
export function isModelsRefusal(error: string | undefined): boolean {
	return !!error && error.startsWith(modelsNotConfigured([]).error);
}
/** The typed throw for in-process seams (extraction pipeline): callers
 *  catch it to skip honestly (trigger) or surface the 503 envelope
 *  (routes) instead of logging a failure. */
export class ModelsNotConfiguredError extends Error {
	readonly envelope: ModelsNotConfigured;
	constructor(missing: ModelSlotName[]) {
		super(modelsNotConfigured(missing).error);
		this.name = "ModelsNotConfiguredError";
		this.envelope = modelsNotConfigured(missing);
	}
}

/** The key-presence refusal (provider-key interlude, owner, 2026-09-25):
 * a PINNED model is not enough — its provider's key must be present, or
 * the action dies mid-stream masked to a generic error. Same envelope
 * family as modelsNotConfigured: HTTP callers get 503 + this JSON;
 * in-band consumers (the job record's error field) carry the human
 * `error` line. `provider` names whose key is gone; `slots` names the
 * slot tier(s) the refused action resolves to that provider. */
export const PROVIDER_KEY_MISSING_CODE = "provider_key_missing" as const;
export interface ProviderKeyMissing {
	/** Human-readable — safe to render as-is. */
	error: string;
	/** The machine discriminator the client switches on. */
	code: typeof PROVIDER_KEY_MISSING_CODE;
	/** The provider whose key is gone, e.g. "openrouter". */
	provider: string;
	/** Which slot tiers the refused action resolves to that provider. */
	slots: ModelSlotName[];
}
/** The refusal wording's invariant tail — the matcher below keys on it
 * (the label prefix varies by provider). */
const PROVIDER_KEY_MISSING_TAIL = "key is set — add one in Settings → Keys";
export function providerKeyMissing(provider: string, slots: ModelSlotName[]): ProviderKeyMissing {
	const label = AUTH_PROVIDER_KEYS.find((p) => p.id === provider)?.label ?? provider;
	return {
		error: `No ${label} ${PROVIDER_KEY_MISSING_TAIL}`,
		code: PROVIDER_KEY_MISSING_CODE,
		provider,
		slots,
	};
}
/** The refusal error text (same discipline as isModelsRefusal): UI
 * consumers detect key-refused work by the wording (info tone, not
 * scary-error) — the envelope's home module owns the string so the
 * writer and the matcher can never drift. */
export function isProviderKeyRefusal(error: string | undefined): boolean {
	return !!error && error.endsWith(PROVIDER_KEY_MISSING_TAIL);
}
/** The typed throw for in-process seams (extraction pipeline) — the
 * ProviderKeyMissing sibling of ModelsNotConfiguredError: callers catch
 * it to skip honestly (trigger) or surface the 503 envelope (routes). */
export class ProviderKeyMissingError extends Error {
	readonly envelope: ProviderKeyMissing;
	constructor(provider: string, slots: ModelSlotName[]) {
		const envelope = providerKeyMissing(provider, slots);
		super(envelope.error);
		this.name = "ProviderKeyMissingError";
		this.envelope = envelope;
	}
}

/** One slot's stored state. BYOK (owner, 2026-09-22): the WRITE side
 *  requires model (a level alone can never run — no factory floor); the
 *  sanitizer keeps whatever is on disk, but RESOLUTION treats a slot
 *  without a model as unset (inert level, no phantom default). */
export interface ModelSlot {
	/** The model swap: both coordinates or neither. */
	model?: { provider: string; id: string };
	/** The thinking budget swap. */
	thinkingLevel?: ThinkingLevel;
}

/** The `models` settings section (owner decision 2026-09-20: a dedicated
 *  section — slots are engine-level choices, not one session's). All slots
 *  optional: an absent slot means every role of its tier runs whatever the
 *  deeper tiers of the chain resolve to (per-role override → factory pin). */
export interface ModelsSettings {
	strong?: ModelSlot;
	cheap?: ModelSlot;
	vision?: ModelSlot;
}

/** First-run gate (model-slots wave, owner 2026-09-20): the app refuses
 *  to start chats until the user has actively picked all three slots —
 *  there ARE no defaults for 33 providers; a configured app is one whose
 *  models section carries a model in every slot. Thinking levels stay
 *  optional (absent = the resolved tier's budget). */
export function slotsConfigured(models: ModelsSettings | undefined): boolean {
	return Boolean(models?.strong?.model && models?.cheap?.model && models?.vision?.model);
}

/** Which slot a role draws from (model slots wave, 2026-09-20). Includes the
 *  conversation pair and pdfReader (not BackgroundModelRoles — the slot
 *  tier spans every role; only background roles surface per-role overrides). */
export const ROLE_SLOT: Readonly<Record<ModelRole, ModelSlotName>> = {
	prober: "strong",
	teacher: "strong",
	researcher: "cheap",
	demoBuilder: "cheap",
	extractor: "cheap",
	auditor: "cheap",
	visualMaker: "vision",
	pdfReader: "vision",
};

/** General settings — app-level behavior. Version DISPLAY and plans login
 *  live outside the record (package.json / auth.json) by owner decision. */
export interface GeneralSettings {
	/** Automatic startup/24h update checks (default ON). Manual checks bypass this. */
	autoUpdate?: boolean;
}

/** Agent settings — everything about the non-conversation machinery. */
export interface AgentSettings {
	/** Background-role model/thinking overrides (absent role = config pin). */
	models?: Partial<Record<BackgroundModelRole, RoleModelOverride>>;
	/** Tool toggles keyed by tool id (absent key = enabled). User-level
	 *  only — no per-chat override (owner decision 2026-09-19). */
	tools?: Record<string, boolean>;
	/** Search-engine preference (search wave, 2026-09-20). OPTIONAL by
	 *  owner decision: setting a key auto-activates its engine — the user
	 *  never chooses an engine to make search work. An explicit choice only
	 *  pins the preference (e.g. when BOTH keys are present); the chosen
	 *  engine must still have its key, else search is honestly unavailable.
	 *  Absent + no key = unavailable (no silent fallback, no default). */
	search?: { engine?: SearchEngineId };
	/** Prober graph tools (wave 7, owner ruling 2026-09-23): read-only
	 *  knowledge-graph views for the prober agent — a session list +
	 *  per-session propositions with understanding levels. Its SUBJECT
	 *  is the graph but its MECHANISM is agent capability (tool
	 *  registration), so it lives here in its OWN subsection, not in the
	 *  tool-toggles map. Absent = enabled (the toggle discipline); the
	 *  effective gate composes graph.enabled AND this switch. */
	graphTools?: { enabled?: boolean };
	/** System-prompt override SWITCHES keyed by segment path (absent key =
	 *  off). Switch-on requires the override file to exist (enforced by the
	 *  route); the switch is explicit so users keep a file on disk but run
	 *  the source default to compare (owner decision 2026-09-19). */
	prompts?: Record<string, boolean>;
}

/** Markdown-rendering knobs — the bare-bones set (owner decision). */
export interface MdRenderingSettings {
	/** Heading font weight (100–900, default 900). CSS resolves the nearest
	 *  available weight of the chosen font — no font introspection needed. */
	headingWeight?: number;
	/** Color for **bold** spans (default #ffffff). */
	boldColor?: string | null;
	/** Color for *italic* spans (default #ffffff). */
	italicColor?: string | null;
}

/** Appearance settings — mode, colors, type, markdown emphasis. */
export interface AppearanceSettings {
	/** "dark" | "light" (default dark). */
	mode?: "dark" | "light";
	/** The one user-chosen color; everything else derives per-mode in code.
	 *  null = the mode's default background. */
	background?: string | null;
	/** The main reading font (everything that is Source Sans 3 today), by
	 *  name — user-chosen from installed fonts. null = Source Sans 3. */
	fontFamily?: string | null;
	/** Reading font size in px (12–24, default 16). Headings render as
	 *  multiples of this, so one knob scales the document coherently. */
	proseFontSize?: number;
	/** Overall interface scale (0.9–1.1, default 1): multiplies the type
	 *  ladder and the spacing base, so type, spacing, icon and control
	 *  sizes grow/shrink together. Viewport-fit shells (dvh, safe-area
	 *  insets) never scale. */
	uiScale?: number;
	/** Session names in CMU Serif (default true — today's look). */
	sessionNameSerif?: boolean;
	mdRendering?: MdRenderingSettings;
}

/** Knowledge-graph settings — a strict dependency ladder (owner decision
 *  2026-09-19): graph → embedding → clustering → labeling, each rung only
 *  meaningful when its parent is on (the UI grays dependents out; stored
 *  values persist but resolve inert). All default true. */
export interface GraphSettings {
	/** MASTER (and, since wave 7, ONLY): off = no extraction, no auditor.
	 *  The wave-7 collapse (owner ruling 2026-09-23) deleted the three
	 *  subordinate rungs — embedding/clustering/labeling — and the BYOK
	 *  embeddingModel: clustering is the free birth-session partition
	 *  derived on read (core/session-clusters.ts), labels ARE session
	 *  names, and the prober graph tools read the ledgers directly — there
	 *  is nothing left to configure. Data stays stored either way. */
	enabled?: boolean;
	/** GRAPH RENDERING (owner, 2026-10-06 — the release graph-controls
	 *  round): gates ONLY the home's main view. Off = the home shows the
	 *  chains view instead of the canvas; the ledgers, the extraction
	 *  pipeline, and every write path are untouched — this is a display
	 *  switch, not a data switch (the extraction master above is the
	 *  data switch). Default on. */
	rendering?: boolean;
	/** The chunk budget (extraction-UX redesign, owner 2026-09-24): the
	 *  transcript-token share of the extractor's context — a run fires
	 *  when a chat's UNCOVERED tokens reach it, and the run batches the
	 *  oldest uncovered messages into runs of ≤ this many tokens. It
	 *  bounds both cost and chunk size (the extractor prompt also
	 *  carries the whole graph + instructions, so a smaller budget means
	 *  more, smaller runs — each paying that fixed overhead).
	 *
	 *  FACTORY DEFAULT 4096 (owner, 2026-10-13: halved back from the
	 *  digest-era 8192 — the labeled passages + message anchors made
	 *  smaller batches worth their overhead again; the pre-setting
	 *  constant was 4096, vision-extraction-coverage.md, 2026-09-15).
	 *  Only the FACTORY moves: an explicit user value always wins.
	 *
	 *  FLOOR 500 (EXTRACTION_CHUNK_TOKENS_FLOOR, the implementer's call
	 *  per the owner's dispatch): every run pays the graph-carrying
	 *  prompt overhead out of the write channel's money — a budget below
	 *  ~500 tokens would fire penny-batches that cost more per extracted
	 *  token than the content is worth, so the sanitizer clamps and the
	 *  PUT rejects below it. NO CEILING on purpose: a large budget just
	 *  delays extraction — the user's stated cost/thoroughness tradeoff,
	 *  not a misconfiguration to police. */
	extractionChunkTokens?: number;
	/** WAFFLE FORK (docs/waffle.md, M1): how many notes-import chunks extract
	 *  IN PARALLEL within one source's map phase. The chat door keeps the
	 *  serialized digest (conversation order matters there); notes chunks are
	 *  independent, so width is pure wall-time. The consolidation pass and
	 *  the audit FIFO stay serialized regardless.
	 *
	 *  FACTORY DEFAULT 4 — flash-tier endpoints held 3-wide for years in the
	 *  shared background semaphore; 4 is the measured-safe step up for the
	 *  notes door alone. Floor 1 (= upstream's serial semantics), ceiling 6
	 *  (provider rate limits police harder values; the sanitizer clamps,
	 *  the PUT rejects above it). */
	extractionParallelism?: number;
}

/**
 * COMPACTION (owner round 14, 2026-10-05): the context-fitting mechanic's
 * user-facing knob. One number — the trigger threshold in context tokens.
 * The effective trigger is min(this, model contextWindow − 16k reserve)
 * (owner ruling: on big models the setting rules; on small ones the
 * window rules before the provider overflows).
 *
 * FACTORY DEFAULT 150_000 (owner ruling).
 *
 * FLOOR 32_000 (implementer's call, the chunk-budget discipline): below
 * the kept tail (20k) + a summary the chat would re-compact every turn —
 * a burn, not a preference. NO CEILING: a huge threshold just means "fit
 * everything" until the window rule binds.
 */
export interface CompactionSettings {
	thresholdTokens?: number;
}

/** WAFFLE FORK (M3, docs/waffle.md #13): remote device access — the
 * token-authed listeners that let paired phones/tablets/second browsers
 * use THIS server as their sync host. The Next server itself always binds
 * 127.0.0.1 (electron/main.cjs's law, untouched); enabling this runs a
 * small bearer-token-authenticated proxy set: loopback plus every
 * PRIVATE interface (Tailscale always, LAN when allowed — never 0.0.0.0,
 * never a routable WAN address). */
export interface RemoteAccessSettings {
	/** Factory ON — the desktop AppImage is the always-on host. */
	enabled?: boolean;
	/** Bind the RFC1918 LAN addresses too (plain HTTP, so the device
	 * cookie rides the ordinary network). Factory ON;
	 * LH_REMOTE_ALLOW_LAN=1 forces it on. */
	allowLan?: boolean;
	/** The listeners' TCP port (factory 3081). */
	port?: number;
	/** An explicit private IPv4 to bind INSTEAD of every private interface
	 * (loopback is always bound). null/absent = every private interface,
	 * re-evaluated at (re)start. */
	interfaceAddress?: string | null;
}

/** Port floor for the remote listener (unprivileged range). */
export const REMOTE_ACCESS_PORT_FLOOR = 1024;
/** Port ceiling (TCP's own). */
export const REMOTE_ACCESS_PORT_CEILING = 65535;
/** Factory port for the remote listener. */
export const REMOTE_ACCESS_DEFAULT_PORT = 3081;

// ─── Waffle settings (WAFFLE CORE, segment 02) ─────────────────────────────

/** The five entry kinds a bare capture can become. Segment 03's EntryKind is
 *  the same union; this copy keeps settings.ts free of a src/core/waffle
 *  runtime import (the section must stay browser-safe). */
export type WaffleCaptureKind = "solution" | "preference" | "note" | "win" | "capture";
export const WAFFLE_CAPTURE_KINDS: readonly WaffleCaptureKind[] = [
	"solution",
	"preference",
	"note",
	"win",
	"capture",
];

/** Quiet hours (design §7.5): a local-time window in which reminders defer
 *  to its end. `p1Exempt` lets priority-1 reminders through. */
export interface QuietHoursSettings {
	/** Local `HH:MM` (sanitised to two digits). */
	from?: string;
	/** Local `HH:MM` (sanitised to two digits). */
	to?: string;
	/** Priority-1 reminders ignore the window. */
	p1Exempt?: boolean;
}

/** Semantic-search embeddings (cloud wave, 2026-11): an OpenAI-compatible
 *  `/embeddings` provider. Absent provider = the `cheap` model slot's
 *  provider when it can embed AND its key is present; otherwise semantic
 *  search is OFF (keyword search is unaffected). */
export interface WaffleEmbeddingSettings {
	provider?: string;
	/** The provider's embedding model id (required with a provider). */
	model?: string;
}

/** Opt-in cloud assist (design §7.5): off at the factory; the daily token
 *  budget is the ceiling the caller checks before spending. */
export interface WaffleCloudAssistSettings {
	enabled?: boolean;
	dailyTokenBudget?: number;
}

/** WAFFLE CORE (design §7.5): the `waffle` section of the one settings
 *  record. DELTA-shaped like every other section — every key optional, an
 *  old record without it resolves to FACTORY_SETTINGS.waffle. ONE owner
 *  (segment 02): later segments read these keys and must not add any. */
export interface WaffleSettings {
	/** Natural-language date parsing in the capture box. */
	smartDates?: boolean;
	/** What a bare capture becomes. */
	defaultCaptureKind?: WaffleCaptureKind;
	/** Automatic reminder offset in minutes; 0 disables automatic reminders. */
	defaultReminderOffsetMin?: number;
	/** The snooze button's default interval in minutes. */
	snoozeDefaultMin?: number;
	quietHours?: QuietHoursSettings;
	/** Mirror reminders into Google Calendar (design §7.5). */
	mirrorRemindersToGcal?: boolean;
	/** The Waffle calendar's id once Google is connected. */
	calendarId?: string | null;
	/** The owner's Gmail address, used for the calendar ACL rule (segment 12). */
	gcalOwnerEmail?: string | null;
	/** Cloud embeddings for semantic search (see WaffleEmbeddingSettings). */
	embedding?: WaffleEmbeddingSettings;
	cloudAssist?: WaffleCloudAssistSettings;
	/** The weekly resurfacing card on Today (segment 16). */
	resurfaceCard?: boolean;
}

/** The fully-resolved waffle block: every key concrete, ready for consumers.
 *  `resolveWaffle` is the downstream entry point — deliberately NOT a field
 *  on EffectiveSettings (see its doc). */
export interface ResolvedWaffleSettings {
	smartDates: boolean;
	defaultCaptureKind: WaffleCaptureKind;
	defaultReminderOffsetMin: number;
	snoozeDefaultMin: number;
	quietHours: { from: string; to: string; p1Exempt: boolean };
	mirrorRemindersToGcal: boolean;
	calendarId: string | null;
	gcalOwnerEmail: string | null;
	embedding: { provider: string | null; model: string | null };
	cloudAssist: { enabled: boolean; dailyTokenBudget: number };
	resurfaceCard: boolean;
}

/** Reminder-offset ceiling: one day, in minutes (design §7.5 allows 0–1440). */
export const WAFFLE_REMINDER_OFFSET_MAX_MIN = 1440;
/** Snooze bounds (design §7.5: 1–1440). */
export const WAFFLE_SNOOZE_MIN_MIN = 1;
export const WAFFLE_SNOOZE_MAX_MIN = 1440;
/** Cloud-assist daily budget ceiling (plan task 02.4: 0–1_000_000 tokens). */
export const WAFFLE_CLOUD_DAILY_TOKEN_BUDGET_MAX = 1_000_000;

/** THE record. Every section optional (delta); unknown top-level keys are
 *  preserved verbatim by the sanitizer (forward-compat with newer records). */
export interface UserSettings {
	version: number;
	general?: GeneralSettings;
	agent?: AgentSettings;
	/** The strong/cheap/vision model slots (model slots wave, 2026-09-20). */
	models?: ModelsSettings;
	appearance?: AppearanceSettings;
	graph?: GraphSettings;
	compaction?: CompactionSettings;
	/** WAFFLE FORK (M3): the remote-device listener. */
	remoteAccess?: RemoteAccessSettings;
	/** WAFFLE CORE (design §7.5): the Waffle section. */
	waffle?: WaffleSettings;
	[key: string]: unknown;
}

/** Factory defaults for everything core can pin (owner decisions
 *  2026-09-19). NO factory models exist anywhere (owner, 2026-09-22 — BYOK
 *  all the way down): the chat section and every slot stay empty until the
 *  user picks, and the per-need gates refuse honestly; tools default on;
 *  prompts default off — hence their absence here. */
export interface FactorySettings {
	version: number;
	general: Required<GeneralSettings>;
	appearance: {
		mode: "dark" | "light";
		background: string | null;
		fontFamily: string | null;
		proseFontSize: number;
		sessionNameSerif: boolean;
		mdRendering: {
			headingWeight: number;
			boldColor: string | null;
			italicColor: string | null;
		};
	};
	graph: Required<GraphSettings>;
	compaction: Required<CompactionSettings>;
	/** WAFFLE FORK (M3): the remote-device listener's resolved shape. */
	remoteAccess: Required<RemoteAccessSettings>;
	/** WAFFLE CORE (design §7.5): the fully-concrete Waffle block. */
	waffle: ResolvedWaffleSettings;
}

export const FACTORY_SETTINGS: FactorySettings = {
	version: CURRENT_SETTINGS_VERSION,
	general: { autoUpdate: true },
	appearance: {
		mode: "dark",
		background: null, // the dark default (#141414) lives in the mode's derivation curve
		fontFamily: null, // Source Sans 3
		proseFontSize: 16,
		sessionNameSerif: true,
		mdRendering: { headingWeight: 900, boldColor: null, italicColor: null },
	},
	graph: { enabled: true, rendering: true, extractionChunkTokens: 4096, extractionParallelism: 4 },
	compaction: { thresholdTokens: 150_000 },
	// WAFFLE FORK (M3): the desktop AppImage is the always-on host — remote
	// access ships ON, LAN included.
	remoteAccess: { enabled: true, allowLan: true, port: REMOTE_ACCESS_DEFAULT_PORT, interfaceAddress: null },
	// WAFFLE CORE (design §7.5): factory values verbatim.
	waffle: {
		smartDates: true,
		defaultCaptureKind: "capture",
		defaultReminderOffsetMin: 30,
		snoozeDefaultMin: 10,
		quietHours: { from: "23:00", to: "07:00", p1Exempt: true },
		mirrorRemindersToGcal: true,
		calendarId: null,
		gcalOwnerEmail: null,
		// Semantic search resolves from the record (provider slug + model id);
		// nothing is pinned at the factory.
		embedding: { provider: null, model: null },
		cloudAssist: { enabled: false, dailyTokenBudget: 50000 },
		resurfaceCard: true,
	},
};

/** The chunk budget's validated floor (GraphSettings.extractionChunkTokens
 *  — see its doc for the penny-batch rationale; the settings PUT names this
 *  in its rejection, the sanitizer clamps to it). */
export const EXTRACTION_CHUNK_TOKENS_FLOOR = 500;

/** WAFFLE FORK: notes-map parallelism bounds (see GraphSettings). */
export const EXTRACTION_PARALLELISM_FLOOR = 1;
export const EXTRACTION_PARALLELISM_CEILING = 6;

// ─── Sanitizer ─────────────────────────────────────────────────────────────

const PROSE_FONT_MIN = 12;
const PROSE_FONT_MAX = 24;

/** Interface-scale bounds (the settings PUT rejects outside them; the
 *  sanitizer clamps). Exported for the PUT parser's message. */
export const UI_SCALE_MIN = 0.9;
export const UI_SCALE_MAX = 1.1;

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

/** #rgb / #rrggbb (case-insensitive) — the only color format we accept. */
export function isHexColor(value: string): boolean {
	return /^#[0-9a-fA-F]{3}$/.test(value) || /^#[0-9a-fA-F]{6}$/.test(value);
}

/** Coerce an arbitrary hex-or-null field: null and valid hex pass through,
 *  anything else becomes null (the factory/per-mode default). */
function sanitizeHexOrNull(value: unknown): string | null {
	if (value === null) return null;
	if (typeof value === "string" && isHexColor(value)) return value;
	return null;
}

const boolOrDrop = (value: unknown): boolean | undefined =>
	typeof value === "boolean" ? value : undefined;

function sanitizeGeneral(raw: Record<string, unknown>): GeneralSettings {
	const out: GeneralSettings = {};
	const autoUpdate = boolOrDrop(raw.autoUpdate);
	if (autoUpdate !== undefined) out.autoUpdate = autoUpdate;
	return out;
}

const THINKING_LEVELS: readonly ThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

function sanitizeRoleOverride(raw: unknown): RoleModelOverride | undefined {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	const out: RoleModelOverride = {};
	if (
		typeof r.model === "object" &&
		r.model !== null &&
		!Array.isArray(r.model) &&
		typeof (r.model as Record<string, unknown>).provider === "string" &&
		typeof (r.model as Record<string, unknown>).id === "string"
	) {
		out.model = {
			provider: (r.model as { provider: string }).provider,
			id: (r.model as { id: string }).id,
		};
	}
	if (typeof r.thinkingLevel === "string" && THINKING_LEVELS.includes(r.thinkingLevel as ThinkingLevel)) {
		out.thinkingLevel = r.thinkingLevel as ThinkingLevel;
	}
	return Object.keys(out).length ? out : undefined;
}

/** The models section (model slots wave, 2026-09-20): each slot keeps
 *  only well-formed parts — the same shape rules as a role override, so a
 *  stale client can't park junk in a slot. */
function sanitizeModels(raw: Record<string, unknown>): ModelsSettings {
	const out: ModelsSettings = {};
	for (const slot of MODEL_SLOTS) {
		const cleaned = sanitizeRoleOverride(raw[slot]);
		if (cleaned) out[slot] = cleaned;
	}
	return out;
}

function sanitizeBooleanMap(raw: unknown): Record<string, boolean> | undefined {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, boolean> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "boolean") out[key] = value;
	}
	return Object.keys(out).length ? out : undefined;
}

function sanitizeAgent(raw: Record<string, unknown>): AgentSettings {
	const out: AgentSettings = {};
	if (raw.models !== null && typeof raw.models === "object" && !Array.isArray(raw.models)) {
		const models: Partial<Record<BackgroundModelRole, RoleModelOverride>> = {};
		for (const [role, override] of Object.entries(raw.models as Record<string, unknown>)) {
			if ((BACKGROUND_MODEL_ROLES as readonly string[]).includes(role)) {
				const cleaned = sanitizeRoleOverride(override);
				if (cleaned) models[role as BackgroundModelRole] = cleaned;
			}
		}
		if (Object.keys(models).length) out.models = models;
	}
	const tools = sanitizeBooleanMap(raw.tools);
	if (tools) out.tools = tools;
	const prompts = sanitizeBooleanMap(raw.prompts);
	if (prompts) out.prompts = prompts;
	// Search preference: lenient read side (an unknown engine id drops;
	// the write side's parser is strict — a stale client can't brick the
	// record, it just loses the pin and auto-detection resumes).
	if (raw.search !== null && typeof raw.search === "object" && !Array.isArray(raw.search)) {
		const engine = (raw.search as Record<string, unknown>).engine;
		if (engine === "tavily" || engine === "brave") out.search = { engine };
	}
	// Prober graph tools (wave 7): its own agent-section subsection —
	// lenient read side (a bad shape drops the key and the default ON
	// resumes; the write side's parser is strict).
	if (raw.graphTools !== null && typeof raw.graphTools === "object" && !Array.isArray(raw.graphTools)) {
		const enabled = (raw.graphTools as Record<string, unknown>).enabled;
		if (enabled === undefined) out.graphTools = {};
		else if (typeof enabled === "boolean") out.graphTools = { enabled };
	}
	return out;
}

function sanitizeMdRendering(raw: unknown): MdRenderingSettings {
	const out: MdRenderingSettings = {};
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return out;
	const r = raw as Record<string, unknown>;
	if (typeof r.headingWeight === "number" && Number.isFinite(r.headingWeight)) {
		out.headingWeight = clamp(Math.round(r.headingWeight), 100, 900);
	}
	if (r.boldColor !== undefined) out.boldColor = sanitizeHexOrNull(r.boldColor);
	if (r.italicColor !== undefined) out.italicColor = sanitizeHexOrNull(r.italicColor);
	return out;
}

function sanitizeAppearance(raw: Record<string, unknown>): AppearanceSettings {
	const out: AppearanceSettings = {};
	if (raw.mode === "dark" || raw.mode === "light") out.mode = raw.mode;
	if (raw.background !== undefined) out.background = sanitizeHexOrNull(raw.background);
	if (raw.fontFamily !== undefined) {
		out.fontFamily = typeof raw.fontFamily === "string" && raw.fontFamily.trim() ? raw.fontFamily : null;
	}
	if (typeof raw.proseFontSize === "number" && Number.isFinite(raw.proseFontSize)) {
		out.proseFontSize = clamp(Math.round(raw.proseFontSize), PROSE_FONT_MIN, PROSE_FONT_MAX);
	}
	if (typeof raw.uiScale === "number" && Number.isFinite(raw.uiScale)) {
		out.uiScale = Math.round(clamp(raw.uiScale, UI_SCALE_MIN, UI_SCALE_MAX) * 100) / 100;
	}
	const sessionNameSerif = boolOrDrop(raw.sessionNameSerif);
	if (sessionNameSerif !== undefined) out.sessionNameSerif = sessionNameSerif;
	if (raw.mdRendering !== undefined) out.mdRendering = sanitizeMdRendering(raw.mdRendering);
	return out;
}

function sanitizeGraph(raw: Record<string, unknown>): GraphSettings {
	// Wave 7 collapse (owner ruling 2026-09-23): the section is the master
	// switch ONLY. The dead rungs' keys (embedding/clustering/labeling/
	// embeddingModel) in existing records are simply UNREAD and DROPPED by
	// this reconstruction — the migration story: the next graph-section
	// write (PUT is replace-whole) persists the collapsed shape, and no
	// active code ever looks at the stale fields.
	//
	// extractionChunkTokens (extraction-UX redesign, 2026-09-24): the chunk
	// budget — clamp-never-reject (the bd68486 discipline): a finite
	// positive number floors to EXTRACTION_CHUNK_TOKENS_FLOOR (fractions
	// floor to integers), anything else drops to the factory default at
	// resolution. A disk record below the floor (older app, hand edit)
	// clamps UP — the floor is a cost protection, not data to honor.
	const out: GraphSettings = {};
	const enabled = boolOrDrop(raw.enabled);
	if (enabled !== undefined) out.enabled = enabled;
	const rendering = boolOrDrop(raw.rendering);
	if (rendering !== undefined) out.rendering = rendering;
	const rawTokens = raw.extractionChunkTokens;
	if (typeof rawTokens === "number" && Number.isFinite(rawTokens) && rawTokens > 0) {
		out.extractionChunkTokens = Math.max(EXTRACTION_CHUNK_TOKENS_FLOOR, Math.floor(rawTokens));
	}
	// extractionParallelism (waffle fork, M1): clamp-into-[floor, ceiling]
	// — both bounds are provider-politeness, not data to honor.
	const rawWidth = raw.extractionParallelism;
	if (typeof rawWidth === "number" && Number.isFinite(rawWidth) && rawWidth > 0) {
		out.extractionParallelism = Math.min(
			EXTRACTION_PARALLELISM_CEILING,
			Math.max(EXTRACTION_PARALLELISM_FLOOR, Math.floor(rawWidth)),
		);
	}
	return out;
}

/** clamp-never-reject (the sanitizer's discipline): a finite positive
 *  number floors to COMPACTION_THRESHOLD_FLOOR, anything else drops (the
 *  factory default resolves at read time). Exported for the PUT parser's
 *  reject-with-rationale (the graph chunk-budget precedent). */
export const COMPACTION_THRESHOLD_FLOOR = 32_000;

function sanitizeCompaction(raw: Record<string, unknown>): CompactionSettings {
	const out: CompactionSettings = {};
	const rawTokens = raw.thresholdTokens;
	if (typeof rawTokens === "number" && Number.isFinite(rawTokens) && rawTokens > 0) {
		out.thresholdTokens = Math.max(COMPACTION_THRESHOLD_FLOOR, Math.floor(rawTokens));
	}
	return out;
}

/** A bindable override: a dotted-quad IPv4 that is loopback, RFC1918, or
 *  Tailscale's CGNAT 100.64/10 — never a public/routable address. */
function isBindableOverride(value: string): boolean {
	const parts = value.split(".");
	if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;
	const a = Number(parts[0]);
	const b = Number(parts[1]);
	return (
		a === 127 ||
		a === 10 ||
		(a === 192 && b === 168) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 100 && b >= 64 && b <= 127)
	);
}

/** WAFFLE FORK (M3): remote-access section sanitizer — clamp-never-reject
 *  like every disk read. Port clamps into [1024, 65535]; interfaceAddress
 *  must be a private IPv4 literal or it drops to null (the all-addresses
 *  rule re-evaluates at start). Enabled/allowLan are strict bools. */
export function sanitizeRemoteAccess(raw: Record<string, unknown>): RemoteAccessSettings {
	const out: RemoteAccessSettings = {};
	if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
	if (typeof raw.allowLan === "boolean") out.allowLan = raw.allowLan;
	const rawPort = raw.port;
	if (typeof rawPort === "number" && Number.isFinite(rawPort)) {
		out.port = Math.min(Math.max(Math.floor(rawPort), REMOTE_ACCESS_PORT_FLOOR), REMOTE_ACCESS_PORT_CEILING);
	}
	// Only a dotted-quad PRIVATE IPv4 (loopback/RFC1918/Tailscale CGNAT) is
	// bindable as an override; a LAN address needs allowLan to stay on.
	if (typeof raw.interfaceAddress === "string" && isBindableOverride(raw.interfaceAddress)) {
		out.interfaceAddress = raw.interfaceAddress;
	} else if (raw.interfaceAddress === null) {
		out.interfaceAddress = null;
	}
	return out;
}

// ─── Waffle section sanitizer + resolver (WAFFLE CORE, segment 02) ─────────

const WAFFLE_KNOWN_KEYS: ReadonlySet<string> = new Set([
	"smartDates",
	"defaultCaptureKind",
	"defaultReminderOffsetMin",
	"snoozeDefaultMin",
	"quietHours",
	"mirrorRemindersToGcal",
	"calendarId",
	"gcalOwnerEmail",
	"embedding",
	"cloudAssist",
	"resurfaceCard",
]);
const QUIET_HOURS_KNOWN_KEYS: ReadonlySet<string> = new Set(["from", "to", "p1Exempt"]);
/** The providers an embedding call can target: the ones whose key the app
 *  stores AND whose endpoint serves embeddings (zai has no embedding model;
 *  deepseek/anthropic/google are not OpenAI-compatible here). */
export const WAFFLE_EMBEDDING_PROVIDERS: readonly string[] = [
	"openai",
	"mistral",
	"together",
	"vercel-ai-gateway",
];
const WAFFLE_EMBEDDING_KNOWN_KEYS: ReadonlySet<string> = new Set(["provider", "model"]);
const WAFFLE_CLOUD_KNOWN_KEYS: ReadonlySet<string> = new Set([
	"enabled",
	"dailyTokenBudget",
]);

/** Forward-compat for a NEWER record: unknown keys inside the waffle block
 *  ride along verbatim, exactly like unknown top-level keys do. Known keys
 *  are excluded so an invalid value can never be re-introduced after the
 *  sanitizer dropped it. */
function preserveUnknownKeys(
	raw: Record<string, unknown>,
	out: Record<string, unknown>,
	known: ReadonlySet<string>,
): void {
	for (const [key, value] of Object.entries(raw)) {
		if (!known.has(key)) out[key] = value;
	}
}

/** A local clock value coerced to `HH:MM` (one- or two-digit hour/minute
 *  accepted). Out-of-range or malformed values drop — the factory `HH:MM`
 *  resolves instead; nothing is "repaired" by guessing a near time. */
function sanitizeClock(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const match = /^(\d{1,2}):(\d{1,2})$/.exec(value.trim());
	if (!match) return undefined;
	const hour = Number(match[1]);
	const minute = Number(match[2]);
	if (hour > 23 || minute > 59) return undefined;
	return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** A trimmed, non-empty string, else undefined (the key drops). */
function sanitizeNonEmptyString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

/** A plausible email address, else undefined. Loose on purpose: the value is
 *  passed to Google's ACL API, which is the real validator. */
function sanitizeEmail(value: unknown): string | undefined {
	const text = sanitizeNonEmptyString(value);
	return text && /^[^\s@]+@[^\s@]+$/.test(text) ? text : undefined;
}

/**
 * WAFFLE CORE (design §7.5): sanitize the `waffle` section. Clamp-never-
 * reject like every other disk read — numbers clamp into their design range,
 * wrong-typed/invalid fields DROP (the factory resolves at read time), and
 * unknown keys survive at every level so an older app never destroys a newer
 * record. Never throws.
 */
export function sanitizeWaffle(raw: Record<string, unknown>): WaffleSettings {
	const out: WaffleSettings = {};

	const smartDates = boolOrDrop(raw.smartDates);
	if (smartDates !== undefined) out.smartDates = smartDates;
	if (
		typeof raw.defaultCaptureKind === "string" &&
		(WAFFLE_CAPTURE_KINDS as readonly string[]).includes(raw.defaultCaptureKind)
	) {
		out.defaultCaptureKind = raw.defaultCaptureKind as WaffleCaptureKind;
	}

	const offset = raw.defaultReminderOffsetMin;
	if (typeof offset === "number" && Number.isFinite(offset)) {
		out.defaultReminderOffsetMin = clamp(
			Math.floor(offset),
			0,
			WAFFLE_REMINDER_OFFSET_MAX_MIN,
		);
	}
	const snooze = raw.snoozeDefaultMin;
	if (typeof snooze === "number" && Number.isFinite(snooze)) {
		out.snoozeDefaultMin = clamp(
			Math.floor(snooze),
			WAFFLE_SNOOZE_MIN_MIN,
			WAFFLE_SNOOZE_MAX_MIN,
		);
	}

	if (raw.quietHours !== null && typeof raw.quietHours === "object" && !Array.isArray(raw.quietHours)) {
		const quietRaw = raw.quietHours as Record<string, unknown>;
		const quiet: QuietHoursSettings = {};
		const from = sanitizeClock(quietRaw.from);
		if (from !== undefined) quiet.from = from;
		const to = sanitizeClock(quietRaw.to);
		if (to !== undefined) quiet.to = to;
		const p1Exempt = boolOrDrop(quietRaw.p1Exempt);
		if (p1Exempt !== undefined) quiet.p1Exempt = p1Exempt;
		preserveUnknownKeys(
			quietRaw,
			quiet as unknown as Record<string, unknown>,
			QUIET_HOURS_KNOWN_KEYS,
		);
		if (Object.keys(quiet).length > 0) out.quietHours = quiet;
	}

	const mirror = boolOrDrop(raw.mirrorRemindersToGcal);
	if (mirror !== undefined) out.mirrorRemindersToGcal = mirror;

	// calendarId / gcalOwnerEmail are nullable strings: an explicit null is a
	// real value (no calendar yet), an invalid value drops to the factory.
	if ("calendarId" in raw) {
		if (raw.calendarId === null) out.calendarId = null;
		else {
			const calendarId = sanitizeNonEmptyString(raw.calendarId);
			if (calendarId !== undefined) out.calendarId = calendarId;
		}
	}
	if ("gcalOwnerEmail" in raw) {
		if (raw.gcalOwnerEmail === null) out.gcalOwnerEmail = null;
		else {
			const email = sanitizeEmail(raw.gcalOwnerEmail);
			if (email !== undefined) out.gcalOwnerEmail = email;
		}
	}

	// embedding: a provider outside the allowlist drops (embeddings OFF); a
	// provider without a model id drops the section (the pair is the unit).
	if (raw.embedding !== null && typeof raw.embedding === "object" && !Array.isArray(raw.embedding)) {
		const embeddingRaw = raw.embedding as Record<string, unknown>;
		const embedding: WaffleEmbeddingSettings = {};
		const provider = sanitizeNonEmptyString(embeddingRaw.provider);
		if (provider !== undefined && WAFFLE_EMBEDDING_PROVIDERS.includes(provider)) {
			embedding.provider = provider;
		}
		const model = sanitizeNonEmptyString(embeddingRaw.model);
		if (model !== undefined) embedding.model = model;
		preserveUnknownKeys(
			embeddingRaw,
			embedding as unknown as Record<string, unknown>,
			WAFFLE_EMBEDDING_KNOWN_KEYS,
		);
		if (embedding.provider && embedding.model) out.embedding = embedding;
	}

	if (
		raw.cloudAssist !== null &&
		typeof raw.cloudAssist === "object" &&
		!Array.isArray(raw.cloudAssist)
	) {
		const cloudRaw = raw.cloudAssist as Record<string, unknown>;
		const cloud: WaffleCloudAssistSettings = {};
		const enabled = boolOrDrop(cloudRaw.enabled);
		if (enabled !== undefined) cloud.enabled = enabled;
		const budget = cloudRaw.dailyTokenBudget;
		if (typeof budget === "number" && Number.isFinite(budget)) {
			cloud.dailyTokenBudget = clamp(
				Math.floor(budget),
				0,
				WAFFLE_CLOUD_DAILY_TOKEN_BUDGET_MAX,
			);
		}
		preserveUnknownKeys(
			cloudRaw,
			cloud as unknown as Record<string, unknown>,
			WAFFLE_CLOUD_KNOWN_KEYS,
		);
		if (Object.keys(cloud).length > 0) out.cloudAssist = cloud;
	}

	const resurfaceCard = boolOrDrop(raw.resurfaceCard);
	if (resurfaceCard !== undefined) out.resurfaceCard = resurfaceCard;

	preserveUnknownKeys(raw, out as unknown as Record<string, unknown>, WAFFLE_KNOWN_KEYS);
	return out;
}

/**
 * WAFFLE CORE (design §7.5): project the delta record's `waffle` section into
 * its fully-concrete form. The downstream entry point for every Waffle
 * surface — deliberately NOT a field on EffectiveSettings, because the
 * Waffle block ships whole from segment 02 while settings-resolution.ts is
 * outside this segment's ownership. `resolveSettings` consumers and Waffle
 * consumers therefore read the same record through two explicit resolvers.
 */
export function resolveWaffle(record: UserSettings | null): ResolvedWaffleSettings {
	const factory = FACTORY_SETTINGS.waffle;
	const waffle = record?.waffle;
	const quiet = waffle?.quietHours;
	const embedding = waffle?.embedding;
	const cloud = waffle?.cloudAssist;
	return {
		smartDates: waffle?.smartDates ?? factory.smartDates,
		defaultCaptureKind: waffle?.defaultCaptureKind ?? factory.defaultCaptureKind,
		defaultReminderOffsetMin:
			waffle?.defaultReminderOffsetMin ?? factory.defaultReminderOffsetMin,
		snoozeDefaultMin: waffle?.snoozeDefaultMin ?? factory.snoozeDefaultMin,
		quietHours: {
			from: quiet?.from ?? factory.quietHours.from,
			to: quiet?.to ?? factory.quietHours.to,
			p1Exempt: quiet?.p1Exempt ?? factory.quietHours.p1Exempt,
		},
		mirrorRemindersToGcal: waffle?.mirrorRemindersToGcal ?? factory.mirrorRemindersToGcal,
		// Nullable fields: an explicit null must survive, so test `undefined`,
		// not truthiness (calendarId is null at the factory today).
		calendarId: waffle?.calendarId !== undefined ? waffle.calendarId : factory.calendarId,
		gcalOwnerEmail:
			waffle?.gcalOwnerEmail !== undefined ? waffle.gcalOwnerEmail : factory.gcalOwnerEmail,
		embedding: { provider: embedding?.provider ?? null, model: embedding?.model ?? null },
		cloudAssist: {
			enabled: cloud?.enabled ?? factory.cloudAssist.enabled,
			dailyTokenBudget: cloud?.dailyTokenBudget ?? factory.cloudAssist.dailyTokenBudget,
		},
		resurfaceCard: waffle?.resurfaceCard ?? factory.resurfaceCard,
	};
}

/**
 * Coerce arbitrary JSON (disk file, network body) into a valid delta record:
 * known fields validated strictly (invalid ones drop/clamp per module doc),
 * UNKNOWN KEYS PRESERVED VERBATIM (a newer record must survive an older
 * app). Never throws. Non-objects → null.
 */
export function sanitizeUserSettings(raw: unknown): UserSettings | null {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	const out: UserSettings = {
		version: typeof r.version === "number" && Number.isInteger(r.version) && r.version >= 1 ? r.version : CURRENT_SETTINGS_VERSION,
	};
	if (r.general !== null && typeof r.general === "object" && !Array.isArray(r.general)) {
		out.general = sanitizeGeneral(r.general as Record<string, unknown>);
	}
	if (r.agent !== null && typeof r.agent === "object" && !Array.isArray(r.agent)) {
		out.agent = sanitizeAgent(r.agent as Record<string, unknown>);
	}
	if (r.appearance !== null && typeof r.appearance === "object" && !Array.isArray(r.appearance)) {
		out.appearance = sanitizeAppearance(r.appearance as Record<string, unknown>);
	}
	if (r.models !== null && typeof r.models === "object" && !Array.isArray(r.models)) {
		const models = sanitizeModels(r.models as Record<string, unknown>);
		if (Object.keys(models).length) out.models = models;
	}
	if (r.graph !== null && typeof r.graph === "object" && !Array.isArray(r.graph)) {
		out.graph = sanitizeGraph(r.graph as Record<string, unknown>);
		if (r.compaction !== undefined && r.compaction !== null && typeof r.compaction === "object") {
			out.compaction = sanitizeCompaction(r.compaction as Record<string, unknown>);
		}
	}
	// WAFFLE FORK (M3): the remote-access section sanitizes like the rest.
	if (r.remoteAccess !== null && typeof r.remoteAccess === "object" && !Array.isArray(r.remoteAccess)) {
		const remoteAccess = sanitizeRemoteAccess(r.remoteAccess as Record<string, unknown>);
		if (Object.keys(remoteAccess).length) out.remoteAccess = remoteAccess;
	}
	// WAFFLE CORE (design §7.5): the waffle section, same delta law.
	if (r.waffle !== null && typeof r.waffle === "object" && !Array.isArray(r.waffle)) {
		const waffle = sanitizeWaffle(r.waffle as Record<string, unknown>);
		if (Object.keys(waffle).length) out.waffle = waffle;
	}
	// Unknown top-level keys ride along untouched (forward-compat). One
	// known-DEAD key is stripped instead of riding: `chat` (the old
	// default-settings section) died with per-session models (owner,
	// 2026-09-28) — a fossil copy on disk must never resurrect through
	// reads (and any later write flushes it from the file for good).
	// `waffle` is skipped for the same reason: an invalid stored value must
	// not resurrect here after sanitizeWaffle dropped it.
	for (const [key, value] of Object.entries(r)) {
		if (key === "chat" || key === "waffle") continue;
		if (!(key in out)) out[key] = value;
	}
	return out;
}
