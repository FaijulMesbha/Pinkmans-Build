/**
 * The Devices map (owner, 2026-11-03) — pure render pins for the topology
 * body and the User-Agent kind classifier.
 *
 * Pinned: host card + listener, one green dot per online device and one grey
 * per offline, "This device" only on the matching id, the offline label
 * carrying the last-seen time, and the other-host probe card's reachable/
 * unreachable copy.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DeviceMapBody, guessDeviceKind, seenLabel, type Topology } from "../components/settings/device-map.tsx";

// Hermetic: remote-access resolves its registry path from LH_DATA_DIR.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-device-map-"));
process.env.LH_DATA_DIR = DATA_DIR;
const { kindFromUserAgent } = await import("../src/server/remote-access.ts");
process.on("exit", () => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

const TOPOLOGY: Topology = {
	role: "host",
	thisDeviceId: null,
	host: {
		name: "waffle-host",
		platform: "linux",
		remoteEnabled: true,
		listener: { address: "100.86.144.22", port: 3081 },
		uptimeSec: 7_320,
		port: 3081,
	},
	devices: [
		{
			id: "dev_phone",
			name: "Pixel 8",
			kind: "phone",
			online: true,
			lastSeenAt: new Date().toISOString(),
			lastIp: "100.101.1.2",
		},
		{
			id: "dev_tablet",
			name: "Galaxy Tab",
			kind: "tablet",
			online: false,
			lastSeenAt: new Date(Date.now() - 7 * 60_000).toISOString(),
			lastIp: "100.101.1.3",
		},
	],
	canPair: true,
};

it("draws the host, one green dot per online device and one grey per offline", () => {
	const html = renderToStaticMarkup(<DeviceMapBody topology={TOPOLOGY} />);
	assert.ok(html.includes("waffle-host"));
	assert.ok(html.includes("100.86.144.22:3081"));
	assert.ok(html.includes("1 of 2 devices online"));
	assert.equal(
		(html.match(/data-testid="device-dot-online"/g) ?? []).length,
		3,
		"host + online phone + the legend's green key",
	);
	assert.equal((html.match(/data-testid="device-dot-offline"/g) ?? []).length, 2, "legend + offline tablet");
	assert.ok(html.includes("Pixel 8"));
	assert.ok(html.includes("7m ago"), "the offline device shows when it was last seen");
	assert.ok(html.includes("Host up 2h 2m"));
});

it("marks exactly the matching device as This device", () => {
	const html = renderToStaticMarkup(
		<DeviceMapBody topology={{ ...TOPOLOGY, role: "client", thisDeviceId: "dev_phone" }} />,
	);
	assert.equal((html.match(/This device/g) ?? []).length, 1);
	assert.ok(html.includes("Host"), "a client labels the topology's root as the host");
	assert.ok(!html.includes("Other hosts"), "the probe row is host-only");
});

it("renders the empty state and the standalone-host explanation", () => {
	const html = renderToStaticMarkup(
		<DeviceMapBody topology={{ ...TOPOLOGY, devices: [] }} desktopShell />,
	);
	assert.ok(html.includes('data-testid="device-map-empty"'));
	assert.ok(html.includes("This laptop · host"));
	assert.ok(html.includes("This window is its own host"));
});

it("renders a probed remote host as reachable or unreachable", () => {
	const reachable = renderToStaticMarkup(
		<DeviceMapBody
			topology={TOPOLOGY}
			otherHost={{
				reachable: true,
				url: "http://100.86.144.22:3081",
				host: { name: "waffle-host", platform: "linux", version: "0.3.8", uptimeSec: 90 },
				latencyMs: 12,
			}}
		/>,
	);
	assert.ok(reachable.includes("answered in 12 ms"));
	const unreachable = renderToStaticMarkup(
		<DeviceMapBody
			topology={TOPOLOGY}
			otherHost={{ reachable: false, url: "http://100.9.9.9:3081", error: "no answer within 2.5 s", latencyMs: 2500 }}
		/>,
	);
	assert.ok(unreachable.includes("no answer within 2.5 s"));
});

it("classifies pairing User-Agents into map glyphs", () => {
	assert.equal(kindFromUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile"), "phone");
	assert.equal(kindFromUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari"), "phone");
	assert.equal(kindFromUserAgent("Mozilla/5.0 (Linux; Android 14; SM-X910) AppleWebKit"), "tablet");
	assert.equal(kindFromUserAgent("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)"), "tablet");
	assert.equal(kindFromUserAgent("Mozilla/5.0 (X11; Linux x86_64) Electron/44.0"), "laptop");
	assert.equal(kindFromUserAgent(null), "device");
});

it("falls back to the name when a legacy ledger row has no kind", () => {
	assert.equal(guessDeviceKind({ name: "My iPad" }), "tablet");
	assert.equal(guessDeviceKind({ name: "Pixel 8" }), "phone");
	assert.equal(guessDeviceKind({ name: "ThinkPad" }), "laptop");
	assert.equal(guessDeviceKind({ name: "Kiosk" }), "device");
	assert.equal(seenLabel(null), "never seen");
});
