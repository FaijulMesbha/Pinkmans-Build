/**
 * Segment 27 · task 27.3 — pairing that names the device.
 *
 * Two halves:
 *
 * 1. THE SETTINGS BLOCK. `PairDeviceHelp` is presentational (URL + token
 *    in, markup out), so the SSR pin holds the three device rows — Phone,
 *    Tablet, Laptop — and the interaction test drives the copy buttons in
 *    a linkedom window with a mocked `navigator.clipboard`.
 * 2. THE INLINE PAIRING PAGE. `pairingPageHtml` is a template string, so
 *    the pin reads its source: after a successful pair it names the paired
 *    device and gives the install path (Chrome ⋮ → Install app in a
 *    browser; "Installed" when already standalone), with the device name
 *    escaped before it reaches the DOM.
 *
 * Hermetic: LH_DATA_DIR before the first import (remote-access binds the
 * registry path lazily, the settings controls import the server barrel).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-pairing-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PAIR_DEVICE_ROWS, PairDeviceHelp, pairingTargets } = await import(
	"../components/settings/remote-devices-section.tsx"
);
const { pairingPageHtml } = await import("../src/server/remote-access.ts");

const URL_FIXTURE = "http://100.101.102.103:3081/?key=abc123def456";
const TOKEN_FIXTURE = "abc123def456";

describe("pairingTargets (one pairing URL per bound address)", () => {
	it("lists every listener, Tailscale first, each carrying the token", () => {
		const targets = pairingTargets(
			{
				listeners: [
					{ address: "100.86.144.22", port: 3081, kind: "tailscale" },
					{ address: "192.168.100.17", port: 3081, kind: "lan" },
					{ address: "127.0.0.1", port: 3081, kind: "loopback" },
				],
			},
			TOKEN_FIXTURE,
		);
		assert.deepEqual(
			targets.map(({ origin, url, label, kind }) => ({ origin, url, label, kind })),
			[
				{ origin: "http://100.86.144.22:3081", url: `http://100.86.144.22:3081/?key=${TOKEN_FIXTURE}`, label: "Tailscale", kind: "tailscale" },
				{ origin: "http://192.168.100.17:3081", url: `http://192.168.100.17:3081/?key=${TOKEN_FIXTURE}`, label: "LAN", kind: "lan" },
				{ origin: "http://127.0.0.1:3081", url: `http://127.0.0.1:3081/?key=${TOKEN_FIXTURE}`, label: "This machine", kind: "loopback" },
			],
		);
	});

	it("a public tunnel origin is the single primary URL; one interface stays one URL", () => {
		const only = [{ address: "100.86.144.22", port: 3081, kind: "tailscale" as const }];
		assert.equal(pairingTargets({ listeners: only }, TOKEN_FIXTURE).length, 1);
		const tunneled = pairingTargets({ listeners: only, publicOrigin: "https://h.ts.net/" }, TOKEN_FIXTURE);
		assert.equal(tunneled[0]!.url, `https://h.ts.net/?key=${TOKEN_FIXTURE}`);
		assert.equal(tunneled[0]!.origin, "https://h.ts.net");
		assert.equal(tunneled[1]!.url, `http://100.86.144.22:3081/?key=${TOKEN_FIXTURE}`);
		assert.deepEqual(pairingTargets(null, TOKEN_FIXTURE), []);
	});

	it("PairDeviceHelp draws the per-address list only when more than one exists", () => {
		const two = pairingTargets(
			{ listeners: [{ address: "192.168.100.17", port: 3081, kind: "lan" }, { address: "127.0.0.1", port: 3081, kind: "loopback" }] },
			TOKEN_FIXTURE,
		);
		const html = renderToStaticMarkup(
			<PairDeviceHelp pairingUrl={two[0]!.url} token={TOKEN_FIXTURE} targets={two} />,
		);
		assert.ok(html.includes('data-testid="pair-address-list"'));
		assert.ok(html.includes("LAN · primary"), "the first target is labeled primary");
		assert.ok(html.includes("This machine"));
		const single = renderToStaticMarkup(
			<PairDeviceHelp pairingUrl={URL_FIXTURE} token={TOKEN_FIXTURE} targets={[two[0]!]} />,
		);
		assert.ok(!single.includes('data-testid="pair-address-list"'), "one interface keeps the old single-URL shape");
	});
});

describe("the pair-a-device help block", () => {
	it("names exactly the three devices and how each one pairs", () => {
		const html = renderToStaticMarkup(<PairDeviceHelp pairingUrl={URL_FIXTURE} token={TOKEN_FIXTURE} />);
		assert.deepEqual(
			PAIR_DEVICE_ROWS.map((row) => row.id),
			["phone", "tablet", "laptop"],
		);
		for (const row of PAIR_DEVICE_ROWS) {
			const i = html.indexOf(`data-testid="pair-device-${row.id}"`);
			assert.ok(i >= 0, `the ${row.device} row exists`);
			const slice = html.slice(i, i + 400);
			assert.ok(slice.includes(row.device), `the ${row.device} row carries its label`);
		}
		assert.ok(html.includes("Install the APK from Settings → About"), "the phone's path names the APK");
		assert.ok(html.includes("Install app"), "the tablet's path names Chrome's install entry");
		assert.ok(html.includes("Client mode"), "the laptop's path names client mode and the browser door");
	});

	it("shows the URL and the token it would copy", () => {
		const html = renderToStaticMarkup(<PairDeviceHelp pairingUrl={URL_FIXTURE} token={TOKEN_FIXTURE} />);
		assert.ok(html.includes(URL_FIXTURE), "the pairing URL is on screen");
		assert.ok(html.includes(TOKEN_FIXTURE), "the pairing token is on screen");
		assert.ok(html.includes('data-testid="pair-copy-url"'));
		assert.ok(html.includes('data-testid="pair-copy-token"'));
	});
});

describe("the copy buttons write the clipboard", () => {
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

	it("Copy URL writes the pairing URL; Copy token writes the token", async () => {
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => root!.render(<PairDeviceHelp pairingUrl={URL_FIXTURE} token={TOKEN_FIXTURE} />));

		// One confirmation slot: the most recent successful write says
		// "Copied"; the earlier button honestly reverts.
		const flush = async () => {
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 50));
			});
		};
		const copyUrl = document.querySelector('[data-testid="pair-copy-url"]') as HTMLButtonElement;
		assert.ok(copyUrl, "the URL copy button rendered");
		await act(async () => copyUrl.click());
		await flush();
		assert.deepEqual(written, [URL_FIXTURE], "the clipboard got the URL");
		assert.match((copyUrl.textContent ?? "").trim(), /Copied/, "the button confirms the write");

		const copyToken = document.querySelector('[data-testid="pair-copy-token"]') as HTMLButtonElement;
		await act(async () => copyToken.click());
		await flush();
		assert.deepEqual(written, [URL_FIXTURE, TOKEN_FIXTURE], "then the token");
		assert.match((copyToken.textContent ?? "").trim(), /Copied/, "the latest action confirms");
	});
});

describe("the inline pairing page", () => {
	const html = pairingPageHtml("http://100.101.102.103:3081");

	it("is the one dependency-free page — plain HTML, its own CSS", () => {
		assert.ok(html.startsWith("<!doctype html>"));
		assert.ok(html.includes("<style>"), "its CSS is inline");
		assert.ok(!html.includes("import "), "no framework, no module graph");
		assert.ok(html.includes('action') === false, "no server round-trip but the pair fetch");
	});

	it("after pairing it names the device and gives the install path", () => {
		assert.ok(html.includes("Paired —"), "the success view names the paired device");
		assert.ok(html.includes("display-mode: standalone"), "standalone is detected by display mode");
		assert.ok(html.includes("Install app"), "a browser window is told: Chrome ⋮ → Install app");
		assert.ok(html.includes("Installed — open from your home screen"), "a standalone window is told it is done");
	});

	it("escapes the device name before it reaches the DOM", () => {
		assert.ok(html.includes("function escapeHtml"), "the escape helper exists");
		assert.ok(
			/escapeHtml\(name\)/.test(html),
			"the name goes through it on its way into innerHTML",
		);
	});
});
