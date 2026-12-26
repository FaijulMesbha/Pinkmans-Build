"use client";

/**
 * Settings → Devices (WAFFLE M3, docs/waffle.md #13; renamed and redrawn
 * 2026-11-03) — the sync host's control surface: a live MAP of what is
 * connected, the token-gated listeners on every private interface
 * (Tailscale always, LAN when allowed — never 0.0.0.0), one pairing
 * URL + QR per bound address, a revocable guest invite (its own card, its
 * own QR — a guest pairs into an isolated session), and the paired-device
 * ledger with per-device revoke.
 *
 * The map (device-map.tsx) is the first thing in the section because the
 * owner's question was "is this host doing anything, and what is connected
 * to it?" — a list could not answer that. Green means seen within two
 * minutes; grey means offline. A second server card can be probed by
 * private address so another AppImage can check this host without pairing.
 *
 * The enable/port/interface trio is the remoteAccess SETTINGS section (the
 * write APPLIES the listener change server-side before the response lands);
 * the pairing token, QR, candidate list, and devices live in
 * /api/remote-access — HOST-ONLY by the route's own forwarded-request
 * guard, so a paired client sees the map plus one honest note instead of a
 * broken form.
 */

import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { SettingsGroup, SettingsRow, Toggle } from "./controls.tsx";
import { DeviceMap } from "./device-map.tsx";
import type { RemoteAccessSettings } from "@/src/core";

interface InterfaceCandidate {
	address: string;
	name: string;
	kind: "tailscale" | "lan";
}

interface RemoteDevice {
	id: string;
	name: string;
	kind?: "phone" | "tablet" | "laptop" | "desktop" | "device";
	/** Absent on pre-guest ledger rows — they are owners. */
	role?: "owner" | "guest";
	createdAt: string;
	lastSeenAt: string | null;
	lastIp: string | null;
}

type AddressKind = "tailscale" | "lan" | "loopback";

interface RemoteAccessStatus {
	enabled: boolean;
	allowLan?: boolean;
	port: number;
	interfaceAddress: string | null;
	candidates: InterfaceCandidate[];
	/** Every bound listener, Tailscale → LAN → this machine. */
	listeners?: Array<{ address: string; port: number; kind: AddressKind }>;
	/** The public HTTPS origin a tunnel (Tailscale Funnel / Cloudflare) exposes;
	 *  null when the host is reachable over the tailnet/LAN only. */
	publicOrigin?: string | null;
	/** The public listener's bind address/port, when one is exposed. */
	publicListener?: { address: string; port: number } | null;
	localPort: number;
	pairingToken: string;
	pairingCreatedAt: string;
	/** The revocable guest invite token; null when none is live. */
	guestPairingToken: string | null;
	/** The guest app's upstream port; null when the host runs no guest process. */
	guestUpstream: number | null;
	devices: RemoteDevice[];
}

/** Relative time for a device's lastSeen: "now", "12m", "3h", "—". */
function seenLabel(iso: string | null): string {
	if (!iso) return "never";
	const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
	if (mins < 1) return "now";
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.round(mins / 60);
	if (hours < 24) return `${hours}h ago`;
	return `${Math.round(hours / 24)}d ago`;
}

/** `http://a:3081/?key=…` → `a:3081` (the state line's address display). */
function hostLabel(url: string): string {
	return (url.split("/?")[0] ?? url).replace(/^https?:\/\//, "");
}

/** The label the Devices section puts on each bound address. */
export const ADDRESS_KIND_LABEL: Record<AddressKind, string> = {
	tailscale: "Tailscale",
	lan: "LAN",
	loopback: "This machine",
};

export interface PairingTarget {
	/** The listener origin (no token) — the state line's display. */
	origin?: string;
	url: string;
	label: string;
	kind: AddressKind;
}

/**
 * Where pairing links (and their QRs) point — ONE per bound address. A
 * public tunnel origin wins as the primary (the phone then needs no VPN and
 * no tailnet membership); otherwise the Tailscale address is primary, then
 * LAN, then this machine. Null/[] means "nothing to pair to".
 */
export function pairingTargets(
	status: Pick<RemoteAccessStatus, "publicOrigin" | "listeners"> | null | undefined,
	token: string,
): PairingTarget[] {
	if (!status) return [];
	const origin = status.publicOrigin?.trim();
	const out: PairingTarget[] = [];
	if (origin) out.push({ origin: origin.replace(/\/+$/, ""), url: `${origin.replace(/\/+$/, "")}/?key=${token}`, label: "Public", kind: "tailscale" });
	for (const listener of status.listeners ?? []) {
		out.push({
			origin: `http://${listener.address}:${listener.port}`,
			url: `http://${listener.address}:${listener.port}/?key=${token}`,
			label: ADDRESS_KIND_LABEL[listener.kind] ?? listener.kind,
			kind: listener.kind,
		});
	}
	return out;
}

/** The Electron shell exposes window.lh; a browser on the host does not. */
function inDesktopShell(): boolean {
	return typeof window !== "undefined" && Boolean((window as { lh?: { platform?: string } }).lh?.platform);
}

/**
 * THE THREE DEVICES (segment 27.3) — one row each inside the existing
 * "Pair a device" group: how the phone, the tablet and the laptop reach
 * this host. Presentational (URL + token in, markup out) so the render
 * pin drives it directly; the copy actions write the clipboard the owner
 * will paste from.
 */
export const PAIR_DEVICE_ROWS: readonly { id: string; device: string; how: string }[] = [
	{ id: "phone", device: "Phone", how: "Install the APK from Settings → About, then paste the URL." },
	{ id: "tablet", device: "Tablet", how: "Open the URL in Chrome, then Chrome's ⋮ → \"Install app\"." },
	{ id: "laptop", device: "Laptop", how: "Client mode: point it at this host (main-host.json), or use the browser door." },
];

export function PairDeviceHelp({
	pairingUrl,
	token,
	targets,
}: {
	pairingUrl: string;
	token: string;
	/** One per bound address (primary first); absent = the single URL only. */
	targets?: PairingTarget[];
}) {
	const [copied, setCopied] = useState<"url" | "token" | null>(null);
	const copy = async (what: "url" | "token", text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			setCopied(what);
		} catch {
			// Clipboard denied (an insecure origin, a permission) — the words
			// stay on screen and the owner selects them by hand.
			setCopied(null);
		}
	};
	return (
		<div className="flex min-w-0 flex-col gap-2 text-xs" data-testid="pair-device-help">
			<div className="flex items-center gap-2">
				<code
					className="block min-w-0 flex-1 truncate rounded-md border bg-background px-2 py-1 text-[11px] text-foreground"
					data-testid="remote-access-url"
				>
					{pairingUrl}
				</code>
				<button
					type="button"
					data-testid="pair-copy-url"
					onClick={() => void copy("url", pairingUrl)}
					className="shrink-0 rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
				>
					{copied === "url" ? "Copied" : "Copy URL"}
				</button>
			</div>
			<div className="flex items-center gap-2">
				<code
					className="min-w-0 flex-1 truncate rounded-md border bg-background px-2 py-1 text-[11px] tracking-wider text-foreground"
					data-testid="remote-access-token"
				>
					{token}
				</code>
				<button
					type="button"
					data-testid="pair-copy-token"
					onClick={() => void copy("token", token)}
					className="shrink-0 rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
				>
					{copied === "token" ? "Copied" : "Copy token"}
				</button>
			</div>
			{targets && targets.length > 1 && (
				<ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="pair-address-list">
					{targets.map((target) => (
						<li
							key={target.url}
							data-testid={`pair-address-${target.kind}`}
							className="flex items-center gap-2 rounded-md border border-border/60 bg-background px-2.5 py-1.5"
						>
							<span className="w-20 shrink-0 text-foreground">
								{target.label}
								{target === targets[0] ? " · primary" : ""}
							</span>
							<a className="min-w-0 flex-1 truncate text-muted-foreground underline-offset-2 hover:underline" href={target.url}>
								{target.url}
							</a>
							<button
								type="button"
								data-testid={`pair-address-copy-${target.kind}`}
								onClick={() => void copy("url", target.url)}
								className="shrink-0 rounded-md border px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11"
							>
								{copied === "url" ? "Copied" : "Copy"}
							</button>
						</li>
					))}
				</ul>
			)}
			<dl className="m-0 flex flex-col gap-1">
				{PAIR_DEVICE_ROWS.map((row) => (
					<div
						key={row.id}
						data-testid={`pair-device-${row.id}`}
						className="flex items-baseline gap-2 rounded-md border border-border/60 bg-background px-2.5 py-1.5"
					>
						<dt className="w-14 shrink-0 text-foreground">{row.device}</dt>
						<dd className="m-0 min-w-0 text-muted-foreground">{row.how}</dd>
					</div>
				))}
			</dl>
		</div>
	);
}

/**
 * THE GUEST INVITE CARD (guest-session wave, 2026-11-03) — one card, three
 * honest states: no guest app upstream on the host (a muted note), no live
 * invite (a create button), or a live invite (URL + QR + copy + revoke).
 * Presentational like PairDeviceHelp — props in, markup out — so the render
 * pin drives it and the section owns the PUT round-trips.
 */
export function GuestInviteCard({
	inviteUrl,
	guestQr,
	upstreamPort,
	onRevoke,
	onCreate,
	copied: copiedProp,
}: {
	/** `http://<listener>:<port>/?key=<guestPairingToken>`; null when no invite is live. */
	inviteUrl: string | null;
	guestQr: string | null;
	/** The guest app's upstream port; null = the host runs no guest process. */
	upstreamPort: number | null;
	onRevoke: () => void;
	onCreate: () => void;
	/** Externally-owned confirmation, when the parent lifts copy state; when
	 *  absent the card keeps its own, exactly like PairDeviceHelp. */
	copied?: boolean;
}) {
	const [ownCopied, setOwnCopied] = useState(false);
	const copied = copiedProp ?? ownCopied;
	const copy = async (text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			setOwnCopied(true);
		} catch {
			// Clipboard denied (an insecure origin, a permission) — the words
			// stay on screen and the guest hoster selects them by hand.
			setOwnCopied(false);
		}
	};

	if (upstreamPort === null) {
		return (
			<p className="text-xs text-muted-foreground" data-testid="guest-access-disabled">
				Guest access is not enabled on this host.
			</p>
		);
	}

	if (inviteUrl === null) {
		return (
			<div className="flex flex-col gap-1.5 text-xs">
				<p className="text-muted-foreground">
					Create a guest invite link — whoever opens it pairs as a guest with their own isolated session.
				</p>
				<div className="flex items-center gap-2">
					<button
						type="button"
						data-testid="guest-invite-create"
						onClick={onCreate}
						className="rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11"
					>
						Create guest invite
					</button>
				</div>
			</div>
		);
	}

	return (
		<div className="flex items-start gap-4" data-testid="guest-invite-card">
			{guestQr && (
				// eslint-disable-next-line @next/next/no-img-element
				<img src={guestQr} alt="Guest invite QR code" width={128} height={128} data-testid="guest-invite-qr" className="rounded-md border border-border" />
			)}
			<div className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs">
				<p className="text-muted-foreground">Guest app on port {upstreamPort}. Open the link on the guest&apos;s device (or scan), enter any name, pair.</p>
				<div className="flex items-center gap-2">
					<code
						className="block min-w-0 flex-1 truncate rounded-md border bg-background px-2 py-1 text-[11px] text-foreground"
						data-testid="guest-invite-url"
					>
						{inviteUrl}
					</code>
					<button
						type="button"
						data-testid="guest-invite-copy"
						onClick={() => void copy(inviteUrl)}
						className="shrink-0 rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
					>
						{copied ? "Copied" : "Copy"}
					</button>
				</div>
				<p className="text-muted-foreground">
					Anyone who opens this link pairs as a guest — they get their own isolated session with the shared AI features, and cannot see your notes, documents, or settings.
				</p>
				<div className="flex items-center gap-2">
					<button
						type="button"
						data-testid="guest-invite-revoke"
						onClick={onRevoke}
						className="rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11"
					>
						Revoke invite
					</button>
				</div>
			</div>
		</div>
	);
}

export function RemoteDevicesSection({
	remoteAccess,
	onSectionChange,
}: {
	remoteAccess: RemoteAccessSettings | undefined;
	onSectionChange: (next: RemoteAccessSettings) => void;
}) {
	const enabled = remoteAccess?.enabled ?? false;
	const port = remoteAccess?.port ?? 3081;
	const interfaceAddress = remoteAccess?.interfaceAddress ?? null;
	const [status, setStatus] = useState<RemoteAccessStatus | null>(null);
	const [primaryUrl, setPrimaryUrl] = useState<string | null>(null);
	const [qrByKind, setQrByKind] = useState<Partial<Record<AddressKind, string>>>({});
	const [guestQr, setGuestQr] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [isClient, setIsClient] = useState(false);

	const readStatus = useCallback(() => {
		fetch("/api/remote-access")
			.then((r) =>
				r.ok
					? (r.json() as Promise<RemoteAccessStatus>)
					: Promise.reject(new Error(String(r.status))),
			)
			.then((data) => {
				setStatus(data);
				setError(null);
				setIsClient(false);
				const targets = pairingTargets(data, data.pairingToken);
				const primary = data.enabled ? (targets[0]?.url ?? null) : null;
				setPrimaryUrl(primary);
				if (primary) {
					// One QR per address (first of each kind wins the QR slot).
					setQrByKind({});
					for (const target of targets.filter((t, i) => targets.findIndex((o) => o.kind === t.kind) === i)) {
						const target_ = target;
						void QRCode.toDataURL(target_.url, { width: 192, margin: 1, color: { dark: "#e7e5e4", light: "#1c1c1c" } }).then((dataUrl) =>
							setQrByKind((prev) => (prev[target_.kind] ? prev : { ...prev, [target_.kind]: dataUrl })),
						);
					}
					// The guest invite's QR: the primary origin, guest token in the key.
					if (data.guestPairingToken) {
						const guestUrl = primary.replace(/\?key=[^&]*$/, `?key=${data.guestPairingToken}`);
						void QRCode.toDataURL(guestUrl, { width: 192, margin: 1, color: { dark: "#e7e5e4", light: "#1c1c1c" } }).then(setGuestQr);
					} else {
						setGuestQr(null);
					}
				} else {
					setPrimaryUrl(null);
					setGuestQr(null);
					setQrByKind({});
				}
			})
			.catch((err: Error) => {
				setStatus(null);
				setPrimaryUrl(null);
				setGuestQr(null);
				setQrByKind({});
				// 404 = this request arrived through the listener (a paired
				// phone/tablet). That is not an error: the host-only control
				// surface is meant to be invisible there. The map still renders.
				setIsClient(err.message === "404");
				setError(err.message === "404" ? null : `Remote-access status unavailable (${err.message}).`);
			});
	}, []);
	// allowLan/interface changes re-read too: the PUT lands before the
	// response, so the state line and candidate list follow the new binds.
	useEffect(() => {
		readStatus();
	}, [readStatus, enabled, port, remoteAccess?.allowLan, interfaceAddress]);

	const act = useCallback(
		(body: Record<string, unknown>) =>
			fetch("/api/remote-access", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}).then((r) => {
				if (!r.ok) setError(`Action failed (${r.status}).`);
				return r.ok;
			}),
		[],
	);

	const pairingToken = status?.pairingToken ?? "";
	const targets = status?.enabled ? pairingTargets(status, pairingToken) : [];
	// The tailnet listener's plain origin (the tunnel line names it too).
	const privateOrigin = targets.filter((target) => target.label !== "Public")[0]?.origin;

	const pairingUrl = status?.enabled ? primaryUrl : null;

	const guestInviteUrl =
		pairingUrl && status?.guestPairingToken
			? pairingUrl.replace(/\?key=[^&]*$/, `?key=${status.guestPairingToken}`)
			: null;

	return (
		<>
			<DeviceMap desktopShell={inDesktopShell()} />

			{status === null ? (
				<p className="text-xs text-muted-foreground" data-testid="devices-client-note">
					{error ??
						(isClient
							? "You are viewing this from a paired device. The host's listener controls and pairing token stay on the host."
							: "Reading the host controls…")}
				</p>
			) : (
				<>
					<SettingsRow
						label="Remote access"
						hint="Let your phone, tablet, or a second browser use this install as its host. Listens on ONE private interface (Tailscale or LAN) — never the open internet. Your API keys never leave this machine."
					>
						<Toggle
							checked={enabled}
							label="Remote access"
							onChange={(on) => onSectionChange({ ...remoteAccess, enabled: on })}
						/>
					</SettingsRow>

					{enabled && (
						<>
							<SettingsGroup label="Listener">
								<SettingsRow label="Port" hint="On the chosen interface only.">
									<input
										type="number"
										min={1024}
										max={65535}
										value={port}
										data-testid="remote-access-port"
										onChange={(e) => {
											const value = Number(e.target.value);
											if (Number.isFinite(value) && value >= 1024 && value <= 65535) {
												onSectionChange({ ...remoteAccess, port: value });
											}
										}}
										className="w-24 rounded-md border bg-background px-2 py-1 text-xs tabular-nums text-foreground"
									/>
									</SettingsRow>
									<SettingsRow
										label="Include LAN"
										hint="Bind the plain-HTTP LAN addresses as well. Off: Tailscale only (still encrypted)."
									>
										<Toggle
											checked={status?.allowLan ?? true}
											label="Include LAN"
											onChange={(on) => onSectionChange({ ...remoteAccess, allowLan: on })}
										/>
									</SettingsRow>
									<SettingsRow label="Interface" hint="Tailscale is preferred — encrypted, no port forwarding, works across networks.">
										<select
											value={interfaceAddress ?? ""}
											data-testid="remote-access-interface"
											onChange={(e) =>
												onSectionChange({
													...remoteAccess,
													interfaceAddress: e.target.value === "" ? null : e.target.value,
												})
											}
											className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
										>
											<option value="">All private interfaces</option>
											{(status?.candidates ?? [])
												.filter((c) => c.kind !== "lan" || (status?.allowLan ?? true))
												.map((c) => (
													<option key={`${c.name}-${c.address}`} value={c.address}>
														{c.address} · {c.name} ({c.kind})
													</option>
												))}
										</select>
									</SettingsRow>
								<p className="text-xs text-muted-foreground" data-testid="remote-access-state">
									{status?.publicOrigin
										? `Listening on ${status.publicOrigin}${privateOrigin ? ` (tailnet ${privateOrigin})` : ""}`
										: targets.length > 0
											? `Listening on ${targets.map((target) => hostLabel(target.origin ?? target.url)).join(", ")}`
											: error ?? "No private interface found yet — start Tailscale (or connect to the LAN) and toggle remote access again."}
								</p>
								{status?.publicOrigin && (
									<p className="text-xs text-muted-foreground" data-testid="remote-access-public-note">
										Reachable from anywhere over HTTPS — the phone needs no VPN.
									</p>
								)}
							</SettingsGroup>

							<SettingsGroup label="Pair a device">
								{status && pairingUrl ? (
									<div className="flex items-start gap-4">
										{targets[0] && qrByKind[targets[0].kind] && (
											// eslint-disable-next-line @next/next/no-img-element
											<img src={qrByKind[targets[0].kind]} alt="Pairing QR code" width={128} height={128} data-testid="remote-access-qr" className="rounded-md border border-border" />
										)}
										<div className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs">
											<p className="text-muted-foreground">
												On the device: open this URL (or scan), enter any name, pair. The token rotates below when you regenerate it.
											</p>
											<PairDeviceHelp pairingUrl={pairingUrl} token={status.pairingToken} targets={targets} />
											<div className="flex items-center gap-2">
												<button
													type="button"
													data-testid="remote-access-regenerate"
													onClick={() => void act({ action: "regenerate-pairing" }).then(readStatus)}
													className="rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11"
												>
													Regenerate
												</button>
											</div>
										</div>
									</div>
								) : (
									<p className="text-xs text-muted-foreground">{error ?? "Waiting for the listener…"}</p>
								)}
							</SettingsGroup>

							<SettingsGroup label="Guest access">
								<GuestInviteCard
									inviteUrl={guestInviteUrl}
									guestQr={guestQr}
									upstreamPort={status?.guestUpstream ?? null}
									onCreate={() => void act({ action: "create-guest-invite" }).then(readStatus)}
									onRevoke={() => void act({ action: "revoke-guest-invite" }).then(readStatus)}
								/>
							</SettingsGroup>

							<SettingsGroup label={`Paired devices (${status?.devices.length ?? 0})`}>
								{(status?.devices.length ?? 0) === 0 ? (
									<p className="text-xs text-muted-foreground" data-testid="remote-devices-empty">
										No devices paired yet.
									</p>
								) : (
									<div className="flex flex-col gap-1.5" data-testid="remote-devices-list">
										{status?.devices.map((device) => (
											<div key={device.id} className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-xs">
												<span className="min-w-0 flex-1 truncate text-foreground">{device.name}</span>
												{device.role === "guest" && (
													<span
														data-testid={`remote-device-guest-${device.id}`}
														className="shrink-0 rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-400"
													>
														Guest
													</span>
												)}
												<span className="shrink-0 tabular-nums text-muted-foreground">
													{seenLabel(device.lastSeenAt)}
													{device.lastIp ? ` · ${device.lastIp}` : ""}
												</span>
												<button
													type="button"
													data-testid={`remote-device-revoke-${device.id}`}
													onClick={() => void act({ action: "revoke", deviceId: device.id }).then(readStatus)}
													className="shrink-0 rounded-md border px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
												>
													Revoke
												</button>
											</div>
										))}
									</div>
								)}
							</SettingsGroup>
						</>
					)}
				</>
			)}
		</>
	);
}
