"use client";

/**
 * THE DEVICE MAP (owner, 2026-11-03) — Settings → Devices.
 *
 * The old section was a list, which answered "what is paired" but not the
 * owner's actual question: "am I connected to the main host, and is it
 * doing anything?" This is the same ledger drawn as a small topology:
 *
 *   [ server ] ─┬─ [ phone ]
 *               ├─ [ tablet ]
 *               └─ [ laptop ]
 *
 * Green = spoke within the last two minutes (live presence, then lastSeen);
 * grey = offline. A guest — paired through the guest invite — draws amber
 * instead of green when online: same presence rule, different role. The host
 * card carries the listener address and uptime, so
 * "is it doing anything" has an answer on screen. A second, optional server
 * card can be probed by address (a second AppImage asking about the main
 * host) through the credential-free /api/health line.
 *
 * Presentational body + one connected wrapper, matching the settings kit's
 * SSR-pinnable shape.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	LaptopIcon,
	MonitorIcon,
	RefreshCwIcon,
	ServerIcon,
	SmartphoneIcon,
	TabletIcon,
	type LucideIcon,
} from "lucide-react";
import { SettingsGroup, SettingsRow } from "./controls.tsx";
import { cn } from "@/lib/utils";

export type DeviceKind = "phone" | "tablet" | "laptop" | "desktop" | "device";

export interface TopologyDevice {
	id: string;
	name: string;
	kind?: DeviceKind;
	/** "guest" = paired through the guest invite — an isolated session, not
	 *  the owner's. Absent on pre-guest ledger rows (they are owners). */
	role?: "owner" | "guest";
	online: boolean;
	lastSeenAt: string | null;
	lastIp: string | null;
}

export interface TopologyHost {
	name: string;
	platform: string;
	remoteEnabled: boolean;
	listener: { address: string; port: number } | null;
	/** Every bound listener (the pairing surface draws one URL per entry). */
	listeners?: Array<{ address: string; port: number; kind: "tailscale" | "lan" | "loopback" }>;
	uptimeSec: number;
	port: number;
}

export interface Topology {
	role: "host" | "client";
	thisDeviceId: string | null;
	host: TopologyHost;
	devices: TopologyDevice[];
	canPair: boolean;
}

export interface ProbedHost {
	reachable: boolean;
	url: string;
	host?: { name: string; platform: string | null; version: string | null; uptimeSec: number | null };
	error?: string;
	latencyMs?: number;
}

const KIND_ICON: Record<DeviceKind, LucideIcon> = {
	phone: SmartphoneIcon,
	tablet: TabletIcon,
	laptop: LaptopIcon,
	desktop: MonitorIcon,
	device: MonitorIcon,
};

/** Older ledger rows have no kind; the display name usually settles it, and
 *  "device" is the honest fallback rather than a wrong glyph. */
export function guessDeviceKind(device: Pick<TopologyDevice, "kind" | "name">): DeviceKind {
	if (device.kind && device.kind in KIND_ICON) return device.kind;
	const name = device.name.toLowerCase();
	if (/ipad|tab|tablet/.test(name)) return "tablet";
	if (/phone|pixel|iphone|galaxy|samsung|oneplus|xiaomi/.test(name)) return "phone";
	if (/laptop|macbook|thinkpad|notebook|book/.test(name)) return "laptop";
	if (/desktop|tower|pc/.test(name)) return "desktop";
	return "device";
}

/** "now", "4m ago", "3h ago", "2d ago" — the map's only time text. */
export function seenLabel(iso: string | null, now: number = Date.now()): string {
	if (iso === null) return "never seen";
	const mins = Math.round((now - new Date(iso).getTime()) / 60_000);
	if (!Number.isFinite(mins)) return "never seen";
	if (mins < 1) return "now";
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.round(mins / 60);
	if (hours < 24) return `${hours}h ago`;
	return `${Math.round(hours / 24)}d ago`;
}

export function uptimeLabel(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return "—";
	const mins = Math.floor(seconds / 60);
	if (mins < 60) return `${mins}m`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h ${mins % 60}m`;
	return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function StatusDot({ online, guest = false }: { online: boolean; guest?: boolean }) {
	return (
		<span
			aria-hidden="true"
			data-testid={online ? "device-dot-online" : "device-dot-offline"}
			className={cn(
				"inline-block size-2 shrink-0 rounded-full",
				online
					? guest
						? "bg-amber-400 shadow-[0_0_0_3px_rgba(251,191,36,0.15)]"
						: "bg-emerald-400 shadow-[0_0_0_3px_rgba(52,211,153,0.15)]"
					: "bg-muted-foreground/30",
			)}
		/>
	);
}

/** One device card. The "This device" badge is what makes the map
 *  self-locating on a phone or tablet. */
export function DeviceCard({
	device,
	thisDevice,
}: {
	device: TopologyDevice;
	thisDevice: boolean;
}) {
	const kind = guessDeviceKind(device);
	const Icon = KIND_ICON[kind];
	const guest = device.role === "guest";
	return (
		<div
			data-testid={`device-card-${device.id}`}
			data-online={device.online ? "true" : "false"}
			className={cn(
				"flex min-w-0 flex-col items-center gap-1.5 rounded-lg border bg-background px-2 py-3 text-center transition-colors pointer-coarse:py-4",
				device.online ? (guest ? "border-amber-500/25" : "border-emerald-500/25") : "border-border/70",
				thisDevice && "ring-1 ring-lh-gold/50",
			)}
		>
			<span className="relative flex size-9 items-center justify-center rounded-full border border-border/70 bg-card text-muted-foreground">
				<Icon className="size-4.5" aria-hidden="true" />
				<span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-background p-0.5">
					<StatusDot online={device.online} guest={guest} />
				</span>
			</span>
			<span className="min-w-0 max-w-full truncate text-xs text-foreground" title={device.name}>
				{device.name}
			</span>
			<span className="text-[10px] text-muted-foreground">
				{device.online ? "Online" : seenLabel(device.lastSeenAt)}
			</span>
			{guest ? (
				<span
					data-testid={`device-map-guest-${device.id}`}
					className="rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-amber-400"
				>
					Guest
				</span>
			) : null}
			{thisDevice ? (
				<span className="rounded-full border border-lh-gold/40 px-1.5 py-px text-[9px] uppercase tracking-wider text-lh-gold">
					This device
				</span>
			) : null}
		</div>
	);
}

/** The map's pure body — topology in, markup out (SSR/render pins). */
export function DeviceMapBody({
	topology,
	desktopShell = false,
	otherHost = null,
	probing = false,
	address = "",
	onAddressChange,
	onProbe,
	onRefresh,
}: {
	topology: Topology | null;
	/** The Electron AppImage draws ITSELF as a laptop; a browser on the host
	 *  draws it as the server it is. */
	desktopShell?: boolean;
	otherHost?: ProbedHost | null;
	probing?: boolean;
	address?: string;
	onAddressChange?: (next: string) => void;
	onProbe?: (url: string) => void;
	onRefresh?: () => void;
}) {
	const inputRef = useRef<HTMLInputElement>(null);
	const hostIcon = desktopShell ? LaptopIcon : ServerIcon;
	const HostIcon = hostIcon;
	const onlineCount = topology?.devices.filter((d) => d.online).length ?? 0;

	return (
		<SettingsGroup label="Map" testid="device-map">
			<div className="rounded-xl border border-border/70 bg-card/40 p-3">
				<div className="flex items-center justify-between gap-2 pb-2">
					<p className="text-[11px] text-muted-foreground">
						{topology === null
							? "Reading the device ledger…"
							: `${onlineCount} of ${topology.devices.length} device${topology.devices.length === 1 ? "" : "s"} online`}
					</p>
					<button
						type="button"
						data-testid="device-map-refresh"
						onClick={onRefresh}
						className="flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11"
					>
						<RefreshCwIcon className="size-3" aria-hidden="true" />
						Refresh
					</button>
				</div>

				{/* The host node. */}
				<div className="flex flex-col items-center gap-1.5">
					<div
						data-testid="device-host-card"
						className="flex w-full max-w-xs items-center gap-2.5 rounded-lg border border-emerald-500/25 bg-background px-3 py-2.5"
					>
						<span className="flex size-9 shrink-0 items-center justify-center rounded-full border border-border/70 bg-card text-foreground">
							<HostIcon className="size-4.5" aria-hidden="true" />
						</span>
						<div className="min-w-0 flex-1">
							<p className="truncate text-xs text-foreground" title={topology?.host.name}>
								{topology?.host.name ?? "…"}
							</p>
							<p className="truncate text-[10px] text-muted-foreground">
								{topology?.role === "client" ? "Host" : desktopShell ? "This laptop · host" : "This machine · host"}
								{topology?.host.listener
									? ` · http://${topology.host.listener.address}:${topology.host.listener.port}`
									: topology?.host.remoteEnabled
										? " · listener starting"
										: " · local only"}
							</p>
						</div>
						<StatusDot online />
					</div>

					{/* Connector. */}
					<span aria-hidden="true" className="h-4 w-px bg-border" />

					{/* Device row. */}
					{topology !== null && topology.devices.length === 0 ? (
						<div
							data-testid="device-map-empty"
							className="w-full rounded-lg border border-dashed border-border/70 px-3 py-3 text-center text-[11px] text-muted-foreground"
						>
							No devices paired yet. Pair the phone or tablet below.
						</div>
					) : (
						<div className="grid w-full grid-cols-2 gap-1.5 sm:grid-cols-4">
							{(topology?.devices ?? []).map((device) => (
								<DeviceCard
									key={device.id}
									device={device}
									thisDevice={device.id === topology?.thisDeviceId}
								/>
							))}
						</div>
					)}
				</div>

				<div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/50 pt-2 text-[10px] text-muted-foreground">
					<span className="flex items-center gap-1"><StatusDot online />Online — seen in the last 2 minutes</span>
					<span className="flex items-center gap-1"><StatusDot online={false} />Offline</span>
					<span className="ml-auto tabular-nums">Host up {uptimeLabel(topology?.host.uptimeSec ?? 0)}</span>
				</div>
			</div>

			{topology?.role === "host" ? (
				<SettingsRow
					label="Other hosts"
					hint="Check whether another machine (a second install) is up. Private or Tailscale address only."
				>
					<div className="flex items-center gap-1.5">
						<input
							ref={inputRef}
							value={address}
							onChange={(e) => onAddressChange?.(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && onProbe && address.trim() !== "") onProbe(address.trim());
							}}
							placeholder="<tailnet-or-lan-ip>:3081"
							aria-label="Other host address"
							data-testid="device-other-host-input"
							spellCheck={false}
							className="w-44 rounded-md border bg-background px-2 py-1 text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-ring"
						/>
						<button
							type="button"
							data-testid="device-other-host-check"
							disabled={probing || address.trim() === ""}
							onClick={() => onProbe?.(address.trim())}
							className="rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11"
						>
							{probing ? "Checking…" : "Check"}
						</button>
					</div>
				</SettingsRow>
			) : null}

			{otherHost !== null ? (
				<div
					data-testid="device-other-host-result"
					data-reachable={otherHost.reachable ? "true" : "false"}
					className={cn(
						"flex items-center gap-2.5 rounded-lg border px-3 py-2",
						otherHost.reachable ? "border-emerald-500/25" : "border-border/70",
					)}
				>
					<span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border/70 bg-card text-muted-foreground">
						<ServerIcon className="size-4" aria-hidden="true" />
					</span>
					<div className="min-w-0 flex-1">
						<p className="truncate text-xs text-foreground">
							{otherHost.reachable ? otherHost.host?.name ?? otherHost.url : otherHost.url}
						</p>
						<p className="text-[10px] text-muted-foreground">
							{otherHost.reachable
								? `Server · up ${uptimeLabel(otherHost.host?.uptimeSec ?? 0)} · answered in ${otherHost.latencyMs ?? 0} ms`
								: `${otherHost.error ?? "unreachable"} · ${otherHost.latencyMs ?? 0} ms`}
						</p>
					</div>
					<StatusDot online={otherHost.reachable} />
				</div>
			) : null}

			{topology?.role === "host" && topology.devices.length === 0 ? (
				<p className="text-[11px] leading-relaxed text-muted-foreground/80">
					This window is its own host: data here lives on this machine. If your phone or tablet are
					set up against a different host, open that host&apos;s address and look at its Devices tab —
					devices appear where they paired.
				</p>
			) : null}
		</SettingsGroup>
	);
}

/** The connected wrapper: topology poll (10 s, visible tab only) + probe. */
export function DeviceMap({ desktopShell }: { desktopShell?: boolean }) {
	const [topology, setTopology] = useState<Topology | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [address, setAddress] = useState("");
	const [otherHost, setOtherHost] = useState<ProbedHost | null>(null);
	const [probing, setProbing] = useState(false);

	const read = useCallback(async () => {
		try {
			const response = await fetch("/api/remote-access/topology", { cache: "no-store" });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			setTopology((await response.json()) as Topology);
			setError(null);
		} catch (cause) {
			setError(`Device map unavailable (${cause instanceof Error ? cause.message : "error"}).`);
		}
	}, []);

	useEffect(() => {
		void read();
	}, [read]);

	// Poll only while the tab is visible: a backgrounded phone must not keep
	// its own dot green by polling from a hidden tab.
	useEffect(() => {
		let timer: ReturnType<typeof setInterval> | null = null;
		const start = () => {
			if (timer === null) timer = setInterval(() => void read(), 10_000);
		};
		const stop = () => {
			if (timer !== null) clearInterval(timer);
			timer = null;
		};
		const onVisibility = () => (document.visibilityState === "visible" ? (start(), void read()) : stop());
		onVisibility();
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			stop();
			document.removeEventListener("visibilitychange", onVisibility);
		};
	}, [read]);

	const probe = useCallback(async (raw: string) => {
		setAddress(raw);
		setProbing(true);
		try {
			const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
			const response = await fetch(
				`/api/remote-access/probe?url=${encodeURIComponent(withScheme)}`,
				{ cache: "no-store" },
			);
			const body = (await response.json()) as ProbedHost & { error?: string };
			setOtherHost(body);
			try {
				localStorage.setItem("lh:other-host", raw);
			} catch {
				/* private mode — the result still shows this session */
			}
		} catch {
			setOtherHost({ reachable: false, url: raw, error: "the check itself failed" });
		} finally {
			setProbing(false);
		}
	}, []);

	// Remember the last checked address (per browser, never server-side) and
	// re-check it once the topology says this is the host — a paired client
	// may not use the host as a probe.
	const autoProbed = useRef(false);
	useEffect(() => {
		if (autoProbed.current || topology?.role !== "host") return;
		autoProbed.current = true;
		try {
			const saved = localStorage.getItem("lh:other-host");
			if (saved !== null && saved !== "") {
				setAddress(saved);
				void probe(saved);
			}
		} catch {
			/* no storage */
		}
	}, [topology?.role, probe]);

	const body = useMemo(
		() => (
			<DeviceMapBody
				topology={topology}
				desktopShell={desktopShell}
				otherHost={otherHost}
				probing={probing}
				address={address}
				onAddressChange={setAddress}
				onProbe={(url) => void probe(url)}
				onRefresh={() => void read()}
			/>
		),
		[topology, desktopShell, otherHost, probing, address, probe, read],
	);

	return (
		<>
			{body}
			{error !== null ? (
				<p data-testid="device-map-error" className="text-xs text-muted-foreground">
					{error}
				</p>
			) : null}
		</>
	);
}
