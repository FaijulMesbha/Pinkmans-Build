"use client";

/**
 * THE WAFFLE NAV BLOCK (segment 06, design §12.1) — the first thing the
 * sidebar shows: the destinations, the collapsible project list (empty
 * until segment 09 fills it), the pinned saved views (empty until a later
 * wave), the Capture action, and the queued-capture badge.
 *
 * A hairline separates the block from the existing session chrome (the
 * owner of that hairline is sidebar.tsx). The row language is the sidebar's
 * own: mono chrome, active = `bg-accent`, and — the one new rule — a 2px
 * gold left rule on the active destination, nowhere else (design §12.2:
 * gold is the capture action, today's marker, this indicator, the pinned
 * star, and the capture textarea's focus border).
 *
 * `WaffleNav` is presentational (props in, markup out) so the render pins
 * can drive it directly; `WaffleNavBlock` is the one connected instance,
 * reading the pathname and announcing the capture intent on the window
 * event bus. The capture dialog mounts once in AppShell and listens — the
 * nav never imports it (no cycle, and the block works before the dialog
 * exists).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
	BrainIcon,
	ChevronRightIcon,
	GraduationCapIcon,
	HeartPulseIcon,
	InboxIcon,
	ListTodoIcon,
	Menu as MenuIcon,
	PlusIcon,
	SettingsIcon,
	SunIcon,
	WaypointsIcon,
	type LucideIcon,
} from "lucide-react";
import { newWriteKey } from "@/lib/outbox";
import { cn } from "@/lib/utils";
import { useGuestMode } from "@/components/guest-mode";
import { LhMark } from "@/components/lh-mark";
import { OfflineBadge, useOutboxDrain } from "@/components/waffle/offline-badge";
import { useServerEvent } from "@/components/server-events";
import { visibleSidebarViews } from "@/components/waffle/saved-views";
import { buildPersonalSections, type PersonalItem, type Project, type SavedView } from "@/src/core";

/** The nav's capture intents — window events, because the dialog is mounted
 *  once at the app frame and the triggers live all over the chrome.
 *  `lh:kbd-*` is the keyboard registry's convention (segment 10 adds the
 *  actions); the `lh:waffle-*` pair is the chrome's own spelling. */
export const WAFFLE_CAPTURE_EVENT = "lh:waffle-capture";
export const WAFFLE_QUICK_CAPTURE_EVENT = "lh:waffle-quick-add";
/** The registry spellings the dialog also answers (segment 10 dispatches
 *  exactly these through `kbdEventForAction`). */
export const WAFFLE_KBD_CAPTURE_EVENT = "lh:kbd-capture";
export const WAFFLE_KBD_QUICK_CAPTURE_EVENT = "lh:kbd-quick-add";

export interface WaffleNavRow {
	id: string;
	label: string;
	href: string;
	/** The rail's glyph (segment 27.1): below 1024 px the block collapses to
	 *  a 56 px icon rail, so each destination carries one icon. The wide
	 *  block keeps its text labels and never shows the glyph. */
	icon: LucideIcon;
}

/** Design §12.1, in order. `/graph` is deliberately absent: it is the old
 *  graph home, reachable from the wordmark and the graph view itself. */
export const WAFFLE_NAV_ROWS: readonly WaffleNavRow[] = [
	{ id: "today", label: "Today", href: "/", icon: SunIcon },
	{ id: "inbox", label: "Inbox", href: "/inbox", icon: InboxIcon },
	{ id: "tasks", label: "Tasks", href: "/tasks", icon: ListTodoIcon },
	{ id: "memory", label: "Memory", href: "/memory", icon: BrainIcon },
	{ id: "academic", label: "Academic", href: "/academic", icon: GraduationCapIcon },
	{ id: "personal", label: "Personal", href: "/personal", icon: HeartPulseIcon },
];

/** A destination is active on its exact path and every path below it — `/`
 *  only on itself (otherwise every route would light Today). Pure. */
export function isActiveNavRow(pathname: string, href: string): boolean {
	if (href === "/") return pathname === "/";
	return pathname === href || pathname.startsWith(`${href}/`);
}

export function WaffleNav({
	pathname,
	pending = 0,
	projects = [],
	savedViews = [],
	onCapture,
	onCreateProject,
	projectError = null,
	personalDue = 0,
}: {
	pathname: string;
	/** Queued captures (the outbox depth); 0 hides the badge. */
	pending?: number;
	/** Personal items due now, shown as a quiet mono count; 0 hides it. */
	personalDue?: number;
	projects?: readonly Project[];
	savedViews?: readonly SavedView[];
	onCapture?: () => void;
	/** Create a project from the sidebar (owner, 2026-11-03 — the tab had
	 *  no way in). Resolves false when the store refuses; the input stays. */
	onCreateProject?: (name: string) => Promise<boolean>;
	projectError?: string | null;
}) {
	// Open by default: the owner's complaint was that the Projects tab had
	// nothing behind it, and a collapsed empty list reads exactly like that.
	// The chevron still collapses it.
	const [projectsOpen, setProjectsOpen] = useState(true);
	// The block itself collapses too (2026-11-08 regroup); open by default
	// for the same reason as Projects — nothing hides behind a closed state.
	const [waffleOpen, setWaffleOpen] = useState(true);
	const [creating, setCreating] = useState(false);
	const [draft, setDraft] = useState("");
	const [saving, setSaving] = useState(false);
	const draftRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (creating) draftRef.current?.focus();
	}, [creating]);

	const submitDraft = async () => {
		const name = draft.trim();
		if (name === "" || saving) return;
		setSaving(true);
		const ok = await (onCreateProject?.(name) ?? Promise.resolve(false));
		setSaving(false);
		if (ok) {
			setDraft("");
			setCreating(false);
			setProjectsOpen(true);
		}
	};

	return (
		<nav aria-label="Waffle" data-testid="waffle-nav">
			{/* The block header: wordmark + the gold capture action. */}
			<div className="mb-1 flex items-center gap-1 px-2">
				<button
					type="button"
					data-testid="waffle-nav-toggle"
					aria-expanded={waffleOpen}
					aria-controls="waffle-nav-body"
					onClick={() => setWaffleOpen((open) => !open)}
					className="flex min-h-6 items-center gap-1 rounded-sm text-xs uppercase tracking-widest text-muted-foreground/70 transition-colors hover:text-foreground pointer-coarse:min-h-11"
				>
					<ChevronRightIcon
						className={cn("size-3 shrink-0 transition-transform", waffleOpen && "rotate-90")}
					/>
					Waffle
				</button>
				<span className="flex-1" />
				<button
					type="button"
					data-testid="waffle-capture-plus"
					aria-label="Capture"
					onClick={onCapture}
					className="ml-auto flex size-6 items-center justify-center rounded-sm border border-lh-gold-line bg-lh-gold-soft text-lh-gold transition-colors hover:border-lh-gold pointer-coarse:size-11"
				>
					<PlusIcon className="size-3.5" />
				</button>
			</div>

			<div id="waffle-nav-body">
				{waffleOpen ? (
					<>
			{/* Capture row — the same action, with the queued badge beside it. */}
			<button
				type="button"
				data-testid="waffle-nav-capture"
				onClick={onCapture}
				className="mb-0.5 flex min-h-8 w-full items-center gap-2 border-l-2 border-l-transparent py-1.5 pl-2.5 pr-2 text-left text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11"
			>
				<PlusIcon className="size-3 shrink-0 text-lh-gold" />
				<span className="flex-1">Capture</span>
				<OfflineBadge count={pending} />
			</button>

			{WAFFLE_NAV_ROWS.map((row) => {
				const active = isActiveNavRow(pathname, row.href);
				return (
					<Link
						key={row.id}
						href={row.href}
						data-testid={`waffle-nav-${row.id}`}
						aria-current={active ? "page" : undefined}
						className={cn(
							"mb-0.5 flex min-h-8 w-full items-center border-l-2 py-1.5 pl-2.5 pr-2 text-sm transition-colors pointer-coarse:min-h-11",
							active
								? "border-l-lh-gold bg-accent text-foreground"
								: "border-l-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
						)}
						>
							<span className="min-w-0 flex-1 truncate">{row.label}</span>
							{row.id === "personal" && personalDue > 0 ? (
								<span
									data-testid="waffle-nav-personal-due"
									className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground/60"
								>
									{personalDue}
								</span>
							) : null}
						</Link>
				);
			})}

			{/* Projects — one level, with a create affordance (owner, 2026-11-03:
			    the tab existed but there was no way to add anything). */}
			<div className="flex items-center gap-0.5">
				<button
					type="button"
					data-testid="waffle-nav-projects"
					aria-expanded={projectsOpen}
					onClick={() => setProjectsOpen((open) => !open)}
					className="flex min-h-8 flex-1 items-center gap-1 border-l-2 border-l-transparent py-1.5 pl-2.5 pr-1 text-left text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11"
				>
					<ChevronRightIcon
						className={cn("size-3 shrink-0 transition-transform", projectsOpen && "rotate-90")}
					/>
					Projects
					{projects.length > 0 ? (
						<span className="ml-auto pr-1 font-mono text-[10px] tabular-nums text-muted-foreground/60">
							{projects.length}
						</span>
					) : null}
				</button>
				{onCreateProject ? (
					<button
						type="button"
						data-testid="waffle-project-new"
						aria-label="New project"
						title="New project"
						onClick={() => {
							setProjectsOpen(true);
							setCreating(true);
						}}
						className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:size-11"
					>
						<PlusIcon className="size-3.5" />
					</button>
				) : null}
			</div>

			{creating ? (
				<form
					data-testid="waffle-project-form"
					className="mb-1 flex items-center gap-1 pl-7 pr-2"
					onSubmit={(event) => {
						event.preventDefault();
						void submitDraft();
					}}
				>
					<input
						ref={draftRef}
						value={draft}
						onChange={(event) => setDraft(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								setCreating(false);
								setDraft("");
							}
						}}
						aria-label="Project name"
						placeholder="Project name"
						disabled={saving}
						className="min-w-0 flex-1 rounded-sm border bg-background px-1.5 py-1 text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-ring pointer-coarse:min-h-11"
					/>
					<button
						type="submit"
						disabled={saving || draft.trim() === ""}
						className="shrink-0 rounded-sm border px-1.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
					>
						Add
					</button>
					<button
						type="button"
						aria-label="Cancel new project"
						onClick={() => {
							setCreating(false);
							setDraft("");
						}}
						className="shrink-0 rounded-sm px-1 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						✕
					</button>
				</form>
			) : null}

			{projectError !== null ? (
				<p data-testid="waffle-project-error" className="px-2 py-1 pl-7 text-[11px] text-red-400">
					{projectError}
				</p>
			) : null}

			{projectsOpen ? (
				projects.length === 0 ? (
					<p className="px-2 py-1 pl-7 text-[11px] text-muted-foreground/60">
						{onCreateProject ? "No projects yet — press + to add one." : "No projects yet."}
					</p>
				) : (
					projects.map((project) => (
						<Link
							key={project.id}
							href={`/projects/${project.id}`}
							data-testid={`waffle-project-${project.id}`}
							aria-current={pathname === `/projects/${project.id}` ? "page" : undefined}
							className={cn(
								"mb-0.5 flex min-h-8 w-full items-center border-l-2 py-1.5 pl-7 pr-2 text-sm transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11",
								pathname === `/projects/${project.id}`
									? "border-l-lh-gold text-foreground"
									: "border-l-transparent text-muted-foreground",
							)}
						>
							{project.kind === "area" ? (
								<span aria-hidden="true" className="mr-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
							) : project.color ? (
								<span
									aria-hidden="true"
									className="mr-1.5 size-1.5 shrink-0 rounded-full"
									style={{ backgroundColor: project.color }}
								/>
							) : null}
							{/* A long project name must not widen the 288 px nav block
							    (segment 27.1: no page-level horizontal scroll). */}
							<span className="truncate">{project.name}</span>
						</Link>
					))
				)
			) : null}

			{/* Pinned saved views — the star is the one gold glyph here. */}
			{savedViews.length > 0 ? (
				<div className="mt-1">
					{savedViews.map((view) => (
						<Link
							key={view.id}
							href={`/tasks?view=${encodeURIComponent(view.id)}`}
							className="mb-0.5 flex min-h-8 w-full items-center gap-2 border-l-2 border-l-transparent py-1.5 pl-2.5 pr-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11"
						>
							<span className="text-lh-gold">★</span>
							<span className="truncate">{view.name}</span>
						</Link>
					))}
				</div>
			) : null}
					</>
				) : null}
			</div>
		</nav>
	);
}

/**
 * THE GUEST NAV BLOCK (guest-session wave, 2026-11-03) — the sidebar nav a
 * non-technical friend sees on the guest server: the ORIGINAL LearnHarness
 * surface only. One destination — the graph — under the same block label and
 * row language as `WaffleNav` (mono chrome label, `border-l-2` rows, active =
 * gold rule + accent fill). No Capture, no projects, no saved views, none of
 * the Waffle rows: those are the owner's private chrome.
 *
 * Presentational (pathname in, markup out) so both sidebar variants and the
 * tests drive it directly; the guest BRANCH lives in `WaffleNavConnected`.
 * Text-only rows — the wide block never shows icons, so the rail's
 * Waypoints glyph has no counterpart here.
 */
export function GuestNavBlock({ pathname }: { pathname: string }) {
	const active = isActiveNavRow(pathname, "/graph");
	return (
		<nav aria-label="LearnHarness" data-testid="guest-nav">
			<div className="mb-1 flex items-center gap-2 px-2">
				<span className="text-xs uppercase tracking-widest text-muted-foreground/70">
					LearnHarness
				</span>
			</div>
			<Link
				href="/graph"
				data-testid="guest-nav-graph"
				aria-current={active ? "page" : undefined}
				className={cn(
					"mb-0.5 flex min-h-8 w-full items-center border-l-2 py-1.5 pl-2.5 pr-2 text-sm transition-colors pointer-coarse:min-h-11",
					active
						? "border-l-lh-gold bg-accent text-foreground"
						: "border-l-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
				)}
			>
				Graph
			</Link>
		</nav>
	);
}

/**
 * THE ICON RAIL (segment 27.1) — the sidebar below 1024 px. A 56 px column of
 * 44×44 targets: home, capture, the destinations, sessions and settings.
 * It is the same block as `WaffleNav`, compressed — one icon per row with the
 * label as its accessible name and tooltip, so a tablet never gets a
 * text sidebar squeezing the content.
 *
 * Presentational (pathname in, markup out) so the render pins can drive it.
 */
export function WaffleRail({
	pathname,
	pending = 0,
	expanded = false,
	guest = false,
	onCapture,
	onToggleSessions,
	onSettings,
}: {
	pathname: string;
	pending?: number;
	/** The full sidebar is showing over the content. */
	expanded?: boolean;
	/** Guest session (guest-session wave, 2026-11-03): the owner chrome — the
	 *  gold capture and the Waffle rows — collapses to one Graph glyph.
	 *  The hamburger, the outbox badge and settings stay. */
	guest?: boolean;
	onCapture?: () => void;
	onToggleSessions?: () => void;
	onSettings?: () => void;
}) {
	const railLink =
		"relative flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
	const graphActive = isActiveNavRow(pathname, "/graph");
	return (
		<aside
			data-testid="sidebar-rail"
			data-variant="rail"
			className="flex h-dvh w-14 shrink-0 flex-col items-center gap-1 overflow-y-auto max-md:hidden border-r border-border/60 bg-background pb-[calc(env(safe-area-inset-bottom)+8px)] pt-[calc(env(safe-area-inset-top)+8px)]"
		>
			<Link href="/graph" aria-label="Home" title="Home" className={railLink}>
				<LhMark className="size-6" />
			</Link>

			{/* The way back to the full sidebar, at the TOP of the rail: on a phone the
			    bottom of a 100dvh column sits under the gesture bar / browser chrome, so
			    the old bottom-only toggle could be unreachable once the sidebar was
			    closed. A hamburger is also the universal "open navigation" affordance. */}
			<button
				type="button"
				data-testid="sidebar-rail-sessions"
				aria-label={expanded ? "Close sidebar" : "Open sidebar"}
				title={expanded ? "Close sidebar" : "Open sidebar"}
				aria-expanded={expanded}
				onClick={onToggleSessions}
				className={cn(railLink, expanded && "bg-accent text-foreground")}
			>
				<MenuIcon className="size-5" />
			</button>

			{/* The owner's capture action; the guest never sees it (guest-session
			    wave, 2026-11-03 — capture is the owner's private inbox feed). */}
			{guest ? null : (
				<button
					type="button"
					data-testid="waffle-rail-capture"
					aria-label="Capture"
					title="Capture"
					onClick={onCapture}
					className="flex size-11 shrink-0 items-center justify-center rounded-md border border-lh-gold-line bg-lh-gold-soft text-lh-gold transition-colors hover:border-lh-gold"
				>
					<PlusIcon className="size-5" />
				</button>
			)}

			<nav
				aria-label={guest ? "LearnHarness" : "Waffle"}
				data-testid="waffle-rail"
				className="flex flex-col gap-1"
			>
				{guest ? (
					/* The guest's one destination, in place of the Waffle rows:
					    the same 44 px target language, the graph glyph for graph. */
					<Link
						href="/graph"
						data-testid="waffle-rail-graph"
						aria-label="Graph"
						title="Graph"
						aria-current={graphActive ? "page" : undefined}
						className={cn(railLink, graphActive && "bg-accent text-foreground")}
					>
						<WaypointsIcon className="size-5" />
						{graphActive ? (
							<span
								aria-hidden="true"
								className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-lh-gold"
							/>
						) : null}
					</Link>
				) : (
					WAFFLE_NAV_ROWS.map((row) => {
						const active = isActiveNavRow(pathname, row.href);
						const Icon = row.icon;
						return (
							<Link
								key={row.id}
								href={row.href}
								data-testid={`waffle-rail-${row.id}`}
								aria-label={row.label}
								title={row.label}
								aria-current={active ? "page" : undefined}
								className={cn(railLink, active && "bg-accent text-foreground")}
							>
								<Icon className="size-5" />
								{active ? (
									<span
										aria-hidden="true"
										className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-lh-gold"
									/>
								) : null}
							</Link>
						);
					})
				)}
			</nav>

			{pending > 0 ? <OfflineBadge count={pending} /> : null}

			<div className="mt-auto flex flex-col gap-1">
				<button
					type="button"
					data-testid="sidebar-rail-settings"
					aria-label="Settings"
					title="Settings"
					onClick={onSettings}
					className={railLink}
				>
					<SettingsIcon className="size-5" />
				</button>
			</div>
		</aside>
	);
}

/** Fire one of the nav's capture intents on the window bus. Guarded for
 *  SSR (the server has no window). */
export function requestCapture(quick = false): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent(quick ? WAFFLE_QUICK_CAPTURE_EVENT : WAFFLE_CAPTURE_EVENT),
	);
}

/** The connected nav: pathname from the router, capture via the window bus,
 *  and the ONE outbox drain loop (this block is always in the app frame, so
 *  the loop has exactly one owner).
 *
 * Segment 26.2 wires the pinned saved views: one read on mount, then
 * `waffle-changed` (the app's notify-then-fetch law) with the usual 250 ms
 * trailing debounce. Only pinned, visible rows reach the markup, so a quiet
 * sidebar stays quiet until the owner saves a view. */
export function WaffleNavBlock({ pending: pendingProp }: { pending?: number } = {}) {
	// Segment 27.1: below 1024 px the sidebar is an icon rail whose OWN
	// component owns the outbox drain (the rail has no nav block to host it).
	// The shell passes the depth down through this prop; the standalone use
	// (no prop) still owns the one loop itself. Two components, not a
	// conditional hook.
	return pendingProp === undefined ? <WaffleNavDraining /> : <WaffleNavConnected pending={pendingProp} />;
}

/** The original connected block: owns the single outbox drain loop. */
function WaffleNavDraining() {
	const { pending } = useOutboxDrain();
	return <WaffleNavConnected pending={pending} />;
}

function WaffleNavConnected({ pending }: { pending: number }) {
	const pathname = usePathname() ?? "";
	const guest = useGuestMode();
	const [views, setViews] = useState<SavedView[] | null>(null);
	const [projects, setProjects] = useState<Project[]>([]);
	const [personalDue, setPersonalDue] = useState(0);
	const [projectError, setProjectError] = useState<string | null>(null);
	const inFlight = useRef(false);

	const refresh = useCallback(async () => {
		if (inFlight.current) return;
		inFlight.current = true;
		try {
			const [viewsResponse, projectsResponse, personalResponse] = await Promise.all([
				fetch("/api/waffle/views", { cache: "no-store" }),
				fetch("/api/waffle/projects?includeArchived=0", { cache: "no-store" }),
				fetch("/api/waffle/personal", { cache: "no-store" }),
			]);
			if (viewsResponse.ok) setViews((await viewsResponse.json()) as SavedView[]);
			if (projectsResponse.ok) setProjects((await projectsResponse.json()) as Project[]);
			if (personalResponse.ok) {
				const body = (await personalResponse.json()) as unknown;
				if (Array.isArray(body)) {
					setPersonalDue(buildPersonalSections(body as PersonalItem[], new Date()).dueCount);
				}
			}
		} catch {
			// A transient failure keeps the last snapshot; the nav stays quiet.
		} finally {
			inFlight.current = false;
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	/** POST one project; false (with a quiet inline message) on refusal. */
	const createProject = useCallback(
		async (name: string): Promise<boolean> => {
			setProjectError(null);
			try {
				const response = await fetch("/api/waffle/projects", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"Idempotency-Key": newWriteKey(),
					},
					body: JSON.stringify({ name }),
				});
				if (!response.ok) {
					const detail = (await response.json().catch(() => ({}))) as { error?: string };
					setProjectError(detail.error ?? `Could not create the project (HTTP ${response.status}).`);
					return false;
				}
				const created = (await response.json()) as Project;
				setProjects((previous) => [...previous, created]);
				return true;
			} catch {
				setProjectError("Could not reach the store — the project was not created.");
				return false;
			}
		},
		[],
	);

	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	useServerEvent("waffle-changed", () => {
		if (debounceRef.current !== null) clearTimeout(debounceRef.current);
		debounceRef.current = setTimeout(() => {
			debounceRef.current = null;
			void refresh();
		}, 250);
	});
	useEffect(
		() => () => {
			if (debounceRef.current !== null) clearTimeout(debounceRef.current);
		},
		[],
	);

	// Guest render (guest-session wave, 2026-11-03): the friend's sidebar is
	// the LearnHarness block only. The hooks above stay mounted so the branch
	// flips without re-owning anything — only the render swaps, the plumbing
	// (the one drain loop lives in `WaffleNavDraining`, above) doesn't.
	if (guest) return <GuestNavBlock pathname={pathname} />;

	return (
		<WaffleNav
			pathname={pathname}
			pending={pending}
			projects={projects}
			savedViews={visibleSidebarViews(views ?? [])}
			onCapture={() => requestCapture(false)}
			onCreateProject={createProject}
			projectError={projectError}
			personalDue={personalDue}
		/>
	);
}
