/**
 * THE GUEST SESSION UI (owner, 2026-11-03) — Settings → Devices' guest half.
 *
 * Three layers, mirroring the pairing tests:
 *
 * 1. THE CARD ALONE. `GuestInviteCard` is presentational (props in, markup
 *    out): the muted note when the host runs no guest app, the create
 *    button when no invite is live, and the live invite — URL carrying the
 *    token, QR, copy, revoke, the isolation line — when one is. One SSR pin
 *    per state; the copy button is driven in a linkedom window with a
 *    mocked `navigator.clipboard`.
 * 2. THE SECTION, mounted against a stubbed /api/remote-access (it fetches
 *    on mount): the live invite renders beside the owner pairing card and
 *    the guest's ledger row carries the amber Guest chip — the owner's row
 *    does not. A tokenless status drops back to the create button; an
 *    upstream-less status renders the disabled note even while enabled.
 * 3. THE MAP. A guest device draws an amber presence dot and a Guest chip
 *    while owners stay green and the offline stay grey.
 *
 * Hermetic: LH_DATA_DIR before the first import (the section's import chain
 * binds the registry path lazily), a stubbed fetch (no network), and real
 * QR encoding (pure JS in Node).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
// Type-only imports are erased — they never load a module, so they cannot
// race the LH_DATA_DIR line below.
import type { Topology } from "../components/settings/device-map.tsx";
import type { RemoteAccessSettings } from "../src/core/settings.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "guest-devices-ui-"));
process.env.LH_DATA_DIR = DATA_DIR;
process.on("exit", () => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

const { GuestInviteCard, RemoteDevicesSection } = await import(
	"../components/settings/remote-devices-section.tsx"
);
const { DeviceMapBody } = await import("../components/settings/device-map.tsx");

// One linkedom window for every mounted test; renderToStaticMarkup pins
// never touch it.
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	Event: dom.window.Event,
	IS_REACT_ACT_ENVIRONMENT: true,
});
const written: string[] = [];
Object.defineProperty(globalThis, "navigator", {
	value: {
		clipboard: {
			writeText: async (text: string) => {
				written.push(text);
			},
		},
	},
	configurable: true,
});

const NOW = new Date().toISOString();
const GUEST_TOKEN = "gUe5tTok3n";
const LISTENER = { address: "100.86.144.22", port: 3081 };
const GUEST_URL = `http://${LISTENER.address}:${LISTENER.port}/?key=${GUEST_TOKEN}`;
const PUBLIC_ORIGIN = "https://waffle-host.tailnet-1234.ts.net";
const OWNER_URL = `http://${LISTENER.address}:${LISTENER.port}/?key=ownertoken1`;

const STATUS: Record<string, unknown> = {
	enabled: true,
	port: 3081,
	interfaceAddress: LISTENER.address,
	candidates: [{ address: LISTENER.address, name: "tailscale0", kind: "tailscale" }],
	listener: { address: LISTENER.address, port: LISTENER.port, kind: "tailscale" },
	listeners: [{ address: LISTENER.address, port: LISTENER.port, kind: "tailscale" }],
	localPort: 3000,
	pairingToken: "ownertoken1",
	pairingCreatedAt: NOW,
	guestPairingToken: GUEST_TOKEN,
	guestUpstream: 3082,
	devices: [
		{ id: "dev_owner", name: "Pixel 8", kind: "phone", role: "owner", createdAt: NOW, lastSeenAt: NOW, lastIp: "100.101.1.2" },
		{ id: "dev_guest", name: "Guest laptop", kind: "laptop", role: "guest", createdAt: NOW, lastSeenAt: NOW, lastIp: "100.101.1.9" },
	],
};

const TOPOLOGY: Topology = {
	role: "host",
	thisDeviceId: null,
	host: {
		name: "waffle-host",
		platform: "linux",
		remoteEnabled: true,
		listener: LISTENER,
		uptimeSec: 7_320,
		port: 3081,
	},
	devices: [
		{ id: "dev_owner", name: "Pixel 8", kind: "phone", role: "owner", online: true, lastSeenAt: NOW, lastIp: "100.101.1.2" },
		{ id: "dev_guest", name: "Guest laptop", kind: "laptop", role: "guest", online: true, lastSeenAt: NOW, lastIp: "100.101.1.9" },
		{ id: "dev_ghost", name: "Guest tablet", kind: "tablet", role: "guest", online: false, lastSeenAt: new Date(Date.now() - 7 * 60_000).toISOString(), lastIp: "100.101.1.8" },
	],
	canPair: true,
};

describe("the guest invite card, alone (presentational)", () => {
	const card = (props: { inviteUrl: string | null; upstreamPort: number | null; guestQr?: string | null }) =>
		renderToStaticMarkup(
			<GuestInviteCard
				inviteUrl={props.inviteUrl}
				guestQr={props.guestQr ?? (props.inviteUrl ? "data:image/png;base64,AAAA" : null)}
				upstreamPort={props.upstreamPort}
				onCreate={() => {}}
				onRevoke={() => {}}
			/>,
		);

	it("the live invite shows the URL with the token, the QR, copy, revoke, and the isolation line", () => {
		const html = card({ inviteUrl: GUEST_URL, upstreamPort: 3082 });
		const i = html.indexOf('data-testid="guest-invite-url"');
		assert.ok(i >= 0, "the invite URL is on screen");
		assert.ok(html.slice(i, i + 300).includes(GUEST_URL), "the URL carries the guest token");
		assert.ok(html.includes('data-testid="guest-invite-qr"'), "the guest QR is beside the URL");
		assert.ok(html.includes('data-testid="guest-invite-copy"'));
		assert.ok(html.includes('data-testid="guest-invite-revoke"'));
		assert.ok(html.includes("Guest app on port 3082"), "the card names the upstream it routes to");
		assert.ok(
			html.includes("cannot see your notes, documents, or settings"),
			"the isolation promise is spelled out",
		);
	});

	it("without the guest app upstream it renders the disabled note and nothing else", () => {
		const html = card({ inviteUrl: null, upstreamPort: null });
		assert.ok(html.includes('data-testid="guest-access-disabled"'));
		assert.ok(html.includes("Guest access is not enabled on this host."));
		assert.ok(!html.includes("guest-invite-create"), "no create button without the upstream");
		assert.ok(!html.includes("guest-invite-url"), "no invite URL without the upstream");
	});

	it("without a live invite it offers the create button", () => {
		const html = card({ inviteUrl: null, upstreamPort: 3082 });
		const i = html.indexOf('data-testid="guest-invite-create"');
		assert.ok(i >= 0, "the create button renders");
		assert.ok(html.slice(i, i + 400).includes("Create guest invite"), "the button is labeled");
		assert.ok(!html.includes("guest-invite-url"), "no URL while no invite is live");
		assert.ok(!html.includes("guest-access-disabled"), "the upstream exists, so not disabled");
	});
});

describe("the guest invite card's copy button", () => {
	let root: Root | undefined;
	let host: HTMLDivElement | undefined;

	afterEach(async () => {
		if (root !== undefined) {
			await act(async () => root?.unmount());
			root = undefined;
		}
		host?.remove();
		host = undefined;
		written.length = 0;
	});

	it("writes the guest URL and confirms", async () => {
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () =>
			root!.render(
				<GuestInviteCard inviteUrl={GUEST_URL} guestQr={null} upstreamPort={3082} onCreate={() => {}} onRevoke={() => {}} />,
			),
		);
		const copy = document.querySelector('[data-testid="guest-invite-copy"]') as HTMLButtonElement;
		assert.ok(copy, "the copy button rendered");
		await act(async () => copy.click());
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		assert.deepEqual(written, [GUEST_URL], "the clipboard got the guest URL");
		assert.match((copy.textContent ?? "").trim(), /Copied/, "the button confirms the write");
	});
});

describe("the devices section against a stubbed status", () => {
	const realFetch = globalThis.fetch;
	let currentStatus: Record<string, unknown> = STATUS;
	let root: Root | undefined;
	let host: HTMLDivElement | undefined;

	const jsonResponse = (body: unknown, code = 200): Response =>
		({ ok: code >= 200 && code < 300, status: code, json: async () => body }) as unknown as Response;

	beforeEach(() => {
		currentStatus = STATUS;
		globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
			const url = String(input);
			if (url.endsWith("/remote-access/topology")) return jsonResponse(TOPOLOGY);
			if (url.endsWith("/remote-access")) return jsonResponse(currentStatus);
			return jsonResponse({ error: "no such route" }, 404);
		}) as typeof fetch;
	});

	const unmountSection = async () => {
		if (root !== undefined) {
			await act(async () => root?.unmount());
			root = undefined;
		}
		host?.remove();
		host = undefined;
	};

	afterEach(async () => {
		globalThis.fetch = realFetch;
		await unmountSection();
	});

	const mountSection = async (remoteAccess: RemoteAccessSettings = { enabled: true }) => {
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () =>
			root!.render(<RemoteDevicesSection remoteAccess={remoteAccess} onSectionChange={() => {}} />),
		);
		// The status fetch, then two QR encodings, then their setStates.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 250));
		});
	};

	const qrSrc = (testId: string): string => {
		const img = document.querySelector(`[data-testid="${testId}"]`) as HTMLImageElement | null;
		assert.ok(img, `${testId} rendered`);
		return img!.getAttribute("src") ?? "";
	};

	it("renders the live guest invite and marks the guest's ledger row", async () => {
		await mountSection();

		const url = document.querySelector('[data-testid="guest-invite-url"]');
		assert.ok(url, "the guest invite URL rendered");
		assert.equal(url!.textContent, GUEST_URL, "the URL is the listener origin with the guest token");

		const ownerUrl = document.querySelector('[data-testid="remote-access-url"]');
		assert.ok(ownerUrl, "the owner pairing URL rendered");
		assert.equal(ownerUrl!.textContent, OWNER_URL, "without a public origin the tailnet URL is used, as before");
		assert.equal(
			document.querySelector('[data-testid="remote-access-public-note"]'),
			null,
			"no tunnel note when no public origin is configured",
		);

		const qr = document.querySelector('[data-testid="guest-invite-qr"]') as HTMLImageElement | null;
		assert.ok(qr, "the guest QR rendered beside the owner's");
		assert.match(qr!.getAttribute("src") ?? "", /^data:image\/png;base64,/, "a real QR data URL");
		assert.ok(document.querySelector('[data-testid="remote-access-qr"]'), "the owner pairing QR is still there");

		const chip = document.querySelector('[data-testid="remote-device-guest-dev_guest"]');
		assert.ok(chip, "the guest's ledger row carries the Guest chip");
		assert.equal((chip!.textContent ?? "").trim(), "Guest");
		assert.equal(
			document.querySelector('[data-testid="remote-device-guest-dev_owner"]'),
			null,
			"the owner's row carries no chip",
		);
		assert.equal(document.querySelector('[data-testid="guest-access-disabled"]'), null);
	});

	it("a public origin wins for the owner and guest links and their QRs", async () => {
		// Learn the tailnet QRs first — same status, no tunnel.
		await mountSection();
		const tailnetOwnerQr = qrSrc("remote-access-qr");
		const tailnetGuestQr = qrSrc("guest-invite-qr");
		await unmountSection();

		currentStatus = { ...STATUS, publicOrigin: PUBLIC_ORIGIN };
		await mountSection();

		const ownerUrl = document.querySelector('[data-testid="remote-access-url"]');
		assert.ok(ownerUrl, "the owner pairing URL rendered");
		assert.equal(
			ownerUrl!.textContent,
			`${PUBLIC_ORIGIN}/?key=ownertoken1`,
			"the owner URL uses the public origin and keeps its token",
		);
		const guestUrl = document.querySelector('[data-testid="guest-invite-url"]');
		assert.ok(guestUrl, "the guest invite URL rendered");
		assert.equal(
			guestUrl!.textContent,
			`${PUBLIC_ORIGIN}/?key=${GUEST_TOKEN}`,
			"the guest URL uses the public origin and keeps its token",
		);

		assert.notEqual(qrSrc("remote-access-qr"), tailnetOwnerQr, "the owner QR encodes the public origin");
		assert.notEqual(qrSrc("guest-invite-qr"), tailnetGuestQr, "the guest QR encodes the public origin");

		const state = document.querySelector('[data-testid="remote-access-state"]');
		assert.ok(state, "the listening line rendered");
		assert.ok(
			(state!.textContent ?? "").includes(`Listening on ${PUBLIC_ORIGIN}`),
			"the listening line leads with the public origin",
		);
		assert.match(
			state!.textContent ?? "",
			/tailnet http:\/\/100\.86\.144\.22:3081/,
			"the tailnet listener stays visible to the owner",
		);
		const note = document.querySelector('[data-testid="remote-access-public-note"]');
		assert.ok(note, "the quiet tunnel note renders");
		assert.match(note!.textContent ?? "", /Reachable from anywhere over HTTPS/);
		assert.equal(document.querySelector('[data-testid="guest-access-disabled"]'), null);
	});

	it("with no live guest token it drops back to the create button", async () => {
		currentStatus = { ...STATUS, guestPairingToken: null };
		await mountSection();

		assert.ok(document.querySelector('[data-testid="guest-invite-create"]'), "the create button renders");
		assert.equal(document.querySelector('[data-testid="guest-invite-url"]'), null, "no stale URL");
		assert.equal(document.querySelector('[data-testid="guest-access-disabled"]'), null, "the upstream is up, not disabled");
	});

	it("with no guest app upstream it renders the disabled note even while enabled", async () => {
		currentStatus = { ...STATUS, guestPairingToken: null, guestUpstream: null };
		await mountSection();

		const note = document.querySelector('[data-testid="guest-access-disabled"]');
		assert.ok(note, "the disabled note renders");
		assert.match(note!.textContent ?? "", /Guest access is not enabled on this host\./);
		assert.equal(document.querySelector('[data-testid="guest-invite-create"]'), null, "no create button without the upstream");
		assert.equal(document.querySelector('[data-testid="guest-invite-url"]'), null);
	});

	it("the Include LAN switch round-trips true → false → true through the section write", async () => {
		const writes: RemoteAccessSettings[] = [];
		currentStatus = { ...STATUS, allowLan: true };
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		const render = (section: RemoteAccessSettings) =>
			act(async () =>
				root!.render(
					<RemoteDevicesSection
						remoteAccess={section}
						onSectionChange={(next) => {
							writes.push(next);
						}}
					/>,
				),
			);
		await render({ enabled: true });
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 250));
		});

		const toggle = () => document.querySelector('[data-testid="toggle-include-lan"]') as HTMLElement | null;
		assert.ok(toggle(), "the switch renders beside the interface select");
		assert.equal(toggle()!.getAttribute("aria-checked"), "true", "factory default stays ON");
		assert.ok(document.querySelector('[data-testid="remote-access-interface"]'), "the interface select stays");

		await act(async () => toggle()!.click());
		assert.deepEqual(writes.at(-1), { enabled: true, allowLan: false }, "off writes the same section with allowLan false");
		assert.equal(writes.length, 1, "one click is ONE section write");
		// The parent echoes server truth back: the switch follows it.
		currentStatus = { ...STATUS, allowLan: false };
		await render({ enabled: true, allowLan: false });
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 100));
		});
		assert.equal(toggle()!.getAttribute("aria-checked"), "false");
		assert.equal(writes.length, 1, "the echo is not another write");

		await act(async () => toggle()!.click());
		assert.deepEqual(writes.at(-1), { enabled: true, allowLan: true }, "back on");
	});
});

describe("the map marks a guest", () => {
	it("a guest draws an amber dot and a Guest chip; owners stay green, offline stays grey", () => {
		const html = renderToStaticMarkup(<DeviceMapBody topology={TOPOLOGY} />);
		assert.ok(html.includes('data-testid="device-map-guest-dev_guest"'), "the online guest carries the chip");
		assert.ok(html.includes('data-testid="device-map-guest-dev_ghost"'), "so does the offline one");
		assert.ok(!html.includes('data-testid="device-map-guest-dev_owner"'), "the owner carries none");
		assert.equal((html.match(/>Guest</g) ?? []).length, 2, "exactly the two guest cards are labeled");
		assert.equal((html.match(/bg-amber-400/g) ?? []).length, 1, "only the online guest's dot is amber");
		assert.equal((html.match(/bg-emerald-400/g) ?? []).length, 3, "host + legend + owner stay green");
		assert.equal(
			(html.match(/data-testid="device-dot-offline"/g) ?? []).length,
			2,
			"legend + the offline guest stay grey",
		);
		assert.equal((html.match(/border-amber-500\/25/g) ?? []).length, 1, "the online guest's card border is amber");
	});
});
