#!/usr/bin/env node
/**
 * Live UI write probe (built 2026-11-06 for the "buttons do nothing" bug).
 *
 * The desktop app in client mode loads the main host over PLAIN HTTP
 * (`window.isSecureContext === false`), which is where `crypto.randomUUID`
 * disappears. This script drives that exact UI with the Chromium that ships
 * in ~/.cache/ms-playwright and reports every non-GET /api/waffle request, so
 * a fix is proven by requests + DOM, not by reading source.
 *
 * Usage: node scripts/ui-write-probe.mjs [taskTitle] [path] [--base URL] [--token TOKEN]
 *   defaults: "zz-ui-probe-delete-me"  "/tasks"  "http://127.0.0.1:3081"
 *
 * Target: the runnable primary host's remote listener (--base, default
 * http://127.0.0.1:3081). Without --token it pairs itself: reads the
 * pairing token from <userData>/data/remote-access.json (in-process, never
 * printed), POSTs /api/pair to mint a temporary device, sets the lh_device
 * cookie the Electron shell would set, and removes that device from the
 * ledger when done (--keep-device skips the removal).
 * EXPECTED AFTER THE FIX: one POST /api/waffle/reminders, one POST
 * /api/waffle/tasks/<id>/complete and one POST /api/waffle/tasks (duplicate).
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import puppeteer from "puppeteer-core";

const positional = [];
const flags = {};
for (let i = 2; i < process.argv.length; i++) {
	const arg = process.argv[i];
	if (arg === "--base" || arg === "--token") flags[arg.slice(2)] = process.argv[++i];
	else if (arg.startsWith("--base=") || arg.startsWith("--token=")) flags[arg.slice(2, arg.indexOf("="))] = arg.slice(arg.indexOf("=") + 1);
	else if (arg === "--keep-device") flags[arg.slice(2)] = "1";
	else positional.push(arg);
}
const base = (flags.base ?? process.env.LH_PROBE_BASE ?? "http://127.0.0.1:3081").replace(/\/+$/, "");
const chrome = path.join(os.homedir(), ".cache/ms-playwright/chromium-1248/chrome-linux64/chrome");
const probeTitle = positional[0] ?? "zz-ui-probe-delete-me";
const pagePath = positional[1] ?? "/tasks";

const browser = await puppeteer.launch({
	executablePath: chrome,
	headless: true,
	args: ["--no-sandbox", "--disable-gpu"],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const url = new URL(base);
let deviceToken = flags.token ?? process.env.LH_PROBE_DEVICE_TOKEN ?? null;

// The primary's own registry. --data-dir overrides; the packaged app keeps
// userData at ~/.config/LearnHarness Waffle (electron/main.cjs DATA_DIR_NAME).
const dataDir =
	flags["data-dir"] ?? process.env.LH_DATA_DIR ?? path.join(os.homedir(), ".config", "LearnHarness Waffle", "data");
const REGISTRY = path.join(dataDir, "remote-access.json");
const PROBE_DEVICE_PREFIX = "ui-write-probe";
let createdDeviceId = null;
// Ledger ids present BEFORE pairing: everything else probe-named afterwards
// is this run's litter (an earlier failed run included).
let preExistingIds = [];
if (!deviceToken) {
	const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
	preExistingIds = (registry.devices ?? []).map((d) => d.id);
	const response = await fetch(`${base}/api/pair`, {
		method: "POST",
		headers: { "content-type": "application/json", "user-agent": "LH-ui-write-probe" },
		body: JSON.stringify({ name: `ui-write-probe ${new Date().toISOString().slice(11, 19)}`, pairingToken: registry.pairingToken }),
	});
	const setCookie = response.headers.get("set-cookie") ?? "";
	deviceToken = /lh_device=([^;]+)/.exec(setCookie)?.[1] ?? null;
	if (!response.ok || !deviceToken) {
		await browser.close();
		throw new Error(`pairing failed: ${response.status} (is the remote listener up on ${base}?)`);
	}
	createdDeviceId = (await response.json()).deviceId ?? null;
}
/** Remove the temporary device from the ledger the pair call wrote (the
 *  running server's in-memory copy forgets it on its next restart; the
 *  token in an already-issued cookie still works until then — no token is
 *  ever printed). Kept minimal: read-modify-write, atomic rename, 0600. */
const revokeProbeDevice = () => {
	if (flags["keep-device"] || (createdDeviceId === null && preExistingIds.length === 0)) return;
	const keep = new Set(preExistingIds.filter((id) => id !== createdDeviceId));
	createdDeviceId = null;
	try {
		const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
		const before = registry.devices?.length ?? 0;
		registry.devices = (registry.devices ?? []).filter(
			(d) => keep.has(d.id) || !String(d.name ?? "").startsWith(PROBE_DEVICE_PREFIX),
		);
		if (registry.devices.length !== before) {
			const tmp = `${REGISTRY}.tmp-probe`;
			fs.writeFileSync(tmp, JSON.stringify(registry, null, "\t"), { encoding: "utf-8", mode: 0o600 });
			fs.renameSync(tmp, REGISTRY);
		}
	} catch (error) {
		console.log("revoke failed:", error?.message ?? error);
	}
};
process.on("exit", revokeProbeDevice);

await page.setCookie({ name: "lh_device", value: deviceToken, domain: url.hostname, path: "/", httpOnly: true });
const reqs = [];
page.on("request", (r) => {
	const u = r.url();
	if (u.includes("/api/waffle") && r.method() !== "GET") reqs.push(`${r.method()} ${u.replace(base, "")} :: ${r.postData()?.slice(0, 200)}`);
});
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message.slice(0, 400)));
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log("CONSOLE", m.type(), m.text().slice(0, 200)); });

await page.goto(`${base}${pagePath}`, { waitUntil: "domcontentloaded", timeout: 45_000 });
await page.waitForSelector('[data-testid="task-list"]', { timeout: 20_000 });
await new Promise((r) => setTimeout(r, 1500));

await page.evaluate((title) => {
	const rows = [...document.querySelectorAll('[data-testid="task-row"]')];
	const row = rows.find((r) => r.querySelector('[data-testid="task-row-title"]')?.textContent?.includes(title));
	row?.querySelector('[data-testid="task-row-open"]')?.click();
}, probeTitle);
await new Promise((r) => setTimeout(r, 800));

// open details
await page.evaluate(() => { const d = document.querySelector('[data-testid="reminder-add"]'); if (d) d.open = true; });
await new Promise((r) => setTimeout(r, 300));

const box = await page.evaluate(() => {
	const b = document.querySelector('[data-testid="reminder-preset-30"]');
	if (!b) return null;
	const r = b.getBoundingClientRect();
	return { x: r.x + r.width / 2, y: r.y + r.height / 2, visible: r.width > 0 && r.height > 0, text: b.textContent };
});
console.log("PRESET BOX:", JSON.stringify(box));
if (box) {
	await page.mouse.click(box.x, box.y);
	await new Promise((r) => setTimeout(r, 2500));
}
console.log("AFTER PRESET CLICK non-GET:", JSON.stringify(reqs, null, 1));
console.log("REMINDERS:", JSON.stringify(await page.evaluate(() =>
	[...document.querySelectorAll('[data-testid="reminder-row"]')].map((r) => r.textContent))));

// complete
const done = await page.evaluate(() => {
	const b = document.querySelector('[data-testid="task-drawer-complete"]');
	if (!b) return null;
	const r = b.getBoundingClientRect();
	return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.textContent, visible: r.height > 0 };
});
console.log("COMPLETE BOX:", JSON.stringify(done));
if (done) {
	await page.mouse.click(done.x, done.y);
	await new Promise((r) => setTimeout(r, 2500));
}
console.log("AFTER COMPLETE non-GET:", JSON.stringify(reqs, null, 1));
console.log("DRAWER STILL OPEN:", await page.evaluate(() => document.querySelector('[data-testid="task-drawer"]') !== null));
console.log("DRAWER COMPLETE LABEL:", await page.evaluate(() => document.querySelector('[data-testid="task-drawer-complete"]')?.textContent));
await page.screenshot({ path: "/tmp/lh-4-after-complete.png" });

// duplicate
const dup = await page.evaluate(() => {
	const b = document.querySelector('[data-testid="task-drawer-duplicate"]');
	if (!b) return null;
	const r = b.getBoundingClientRect();
	return { x: r.x + r.width / 2, y: r.y + r.height / 2, visible: r.height > 0 };
});
console.log("DUP BOX:", JSON.stringify(dup));
if (dup) {
	await page.mouse.click(dup.x, dup.y);
	await new Promise((r) => setTimeout(r, 2500));
}
console.log("AFTER DUPLICATE non-GET:", JSON.stringify(reqs, null, 1));
await page.screenshot({ path: "/tmp/lh-5-after-dup.png" });
await browser.close();
revokeProbeDevice();
