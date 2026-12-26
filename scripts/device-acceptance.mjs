#!/usr/bin/env node
// DEVICE ACCEPTANCE (segment 27.4) — one script, all three devices.
//
//   node scripts/device-acceptance.mjs --base http://127.0.0.1:3080 \
//        --secret "$LH_DESKTOP_API_SECRET"            # the local Next port, read-only
//   node scripts/device-acceptance.mjs --base http://127.0.0.1:3081 \
//        --cookie "<lh_device value>"                 # the remote listener (paired)
//   node scripts/device-acceptance.mjs --base http://127.0.0.1:3081 \
//        --bearer "<device token>" --write-probe      # arms one reminder ~60 s out
//   node scripts/device-acceptance.mjs --base http://127.0.0.1:3081 \
//        --cookie ... --adb <serial>                  # also drives the phone
//
// The remote listener (port 3081) authenticates PAIRED DEVICES only: pass the
// device's token with --cookie (the `lh_device` cookie, as a browser sends it)
// or --bearer (Authorization: Bearer). The desktop capability secret is
// refused there by design (a remote client can never present it); use --secret
// (or LH_DESKTOP_API_SECRET) only against the laptop's own local port, where
// src/server/desktop-access.ts gates every /api/* route on it.
//
// The script NEVER deletes anything. With --write-probe it creates exactly
// three rows stamped `waffle-acceptance-<epoch>` and prints their ids for
// hand cleanup; the reminder is armed ~60 s out so a notification is
// observable before the run ends.
//
// The pure parts (the matrix, the summary, the adb command builder) are
// exported for tests; the CLI is guarded at the bottom.
import * as fs from "node:fs";
import * as childProcess from "node:child_process";
import { pathToFileURL } from "node:url";

/** The Android client (mobile/capacitor.config.json). */
export const ANDROID_PACKAGE = "com.waffle.learnharness";
const ANDROID_ACTIVITY = "com.waffle.learnharness/.MainActivity";
const SHOT_DIR = "docs/superpowers/progress/shots";
/** The share intent's marker: the mobile app parks EXTRA_TEXT in the capture sheet. */
const SHARE_TEXT = "waffle-acceptance share intent — parked in the capture sheet";

/**
 * THE MATRIX (design §12, brief 27.4). Stable ids — the docs table and the
 * segment evidence cite them. `optional: true` marks the two checks whose
 * failure is a missing owner setup (models not downloaded, Google not
 * connected): they count as SKIP, never FAIL.
 */
export function buildChecks(base) {
	const origin = base.replace(/\/+$/, "");
	const get = (path) => `${origin}${path}`;
	// schedule wants a window (design §13: "what should the phone schedule
	// next") and notifications wants an instant — the routes' own validation
	// (deviation #39: the brief's literal "?since=0" predates that contract).
	const now = Date.now();
	const WEEK_MS = 7 * 86_400_000;
	return [
		{ id: "entries", label: "entries?limit=1", url: get("/api/waffle/entries?limit=1"), expect: 200 },
		{ id: "tasks", label: "tasks?limit=1", url: get("/api/waffle/tasks?limit=1"), expect: 200 },
		{ id: "projects", label: "projects", url: get("/api/waffle/projects"), expect: 200 },
		{ id: "labels", label: "labels", url: get("/api/waffle/labels"), expect: 200 },
		{ id: "views", label: "views", url: get("/api/waffle/views"), expect: 200 },
		{
			id: "schedule",
			label: "schedule?from&to",
			url: get(
				`/api/waffle/schedule?from=${encodeURIComponent(new Date(now).toISOString())}&to=${encodeURIComponent(new Date(now + WEEK_MS).toISOString())}`,
			),
			expect: 200,
		},
		{
			id: "notifications",
			label: "notifications?since=<epoch instant>",
			url: get(`/api/waffle/notifications?since=${encodeURIComponent(new Date(0).toISOString())}`),
			expect: 200,
		},
		{
			id: "ml-status",
			label: "ml/status",
			url: get("/api/waffle/ml/status"),
			expect: 200,
			optional: true,
			optionalBecause: "models not downloaded is an owner setup, not a defect",
		},
		{ id: "academic-courses", label: "academic/courses", url: get("/api/waffle/academic/courses"), expect: 200 },
		{ id: "insights", label: "insights", url: get("/api/waffle/insights"), expect: 200 },
		{
			id: "calendar-status",
			label: "calendar/status",
			url: get("/api/waffle/calendar/status"),
			expect: 200,
			optional: true,
			optionalBecause: "Google not connected is an owner setup, not a defect",
		},
		{
			id: "search-keyword-arabic",
			label: "search?q=كتاب (keyword)",
			url: get(`/api/waffle/search?q=${encodeURIComponent("كتاب")}`),
			expect: 200,
		},
		{ id: "search-meaning", label: "search?q=buku&mode=meaning", url: get("/api/waffle/search?q=buku&mode=meaning"), expect: 200 },
		{
			id: "remote-access-host-only",
			label: "/api/remote-access is host-only",
			url: get("/api/remote-access"),
			expect: 404,
			// Through the real listener the proxy stamps this mark itself; sent
			// by hand it only denies MORE (route comment) — the check proves the
			// device ledger never leaves the host from either origin.
			headers: { "x-lh-forwarded": "1" },
		},
	];
}

/** Count a results array. `exitCode` is non-zero ONLY on a FAIL — a SKIP is
 *  an honest "not set up", never a red row. */
export function summarize(results) {
	const pass = results.filter((row) => row.status === "pass").length;
	const fail = results.filter((row) => row.status === "fail").length;
	const skip = results.filter((row) => row.status === "skip").length;
	return { pass, fail, skip, exitCode: fail > 0 ? 1 : 0 };
}

/**
 * THE ADB PASS (ZCODE-KIT §5 setup). The argv arrays IN ORDER: install,
 * grant notifications, allow exact alarms, escape battery optimization,
 * restart the app, screenshot into the shots dir, read the notification
 * shade, drive the share intent, then airplane-mode off/on for the offline
 * outbox capture. Every step prints PASS/FAIL when run; a missing device is
 * SKIP, never FAIL (the CLI handles that — the builder only builds).
 */
export function adbCommands(serial, apk) {
	const adb = (...args) => ["adb", "-s", serial, ...args];
	const shot = `${SHOT_DIR}/waffle-acceptance-${ANDROID_PACKAGE}.png`;
	return [
		adb("install", "-r", apk),
		adb("shell", "pm", "grant", ANDROID_PACKAGE, "android.permission.POST_NOTIFICATIONS"),
		adb("shell", "appops", "set", ANDROID_PACKAGE, "SCHEDULE_EXACT_ALARM", "allow"),
		adb("shell", "dumpsys", "deviceidle", "whitelist", `+${ANDROID_PACKAGE}`),
		adb("shell", "am", "force-stop", ANDROID_PACKAGE),
		adb("shell", "am", "start", "-n", ANDROID_ACTIVITY),
		adb("shell", "screencap", "-p", "/sdcard/waffle-acceptance.png"),
		adb("pull", "/sdcard/waffle-acceptance.png", shot),
		// With --write-probe the run armed a reminder ~60 s out: this dump must
		// show the Waffle notification before the app is restarted again.
		adb("shell", "dumpsys", "notification", "--noredact"),
		adb(
			"shell",
			"am",
			"start",
			"-a",
			"android.intent.action.SEND",
			"-t",
			"text/plain",
			"--es",
			"android.intent.extra.TEXT",
			SHARE_TEXT,
		),
		// Offline: toggle airplane, capture one item (it queues in the outbox),
		// restore. The queued depth is the offline badge's number.
		adb("shell", "cmd", "connectivity", "airplane-mode", "enable"),
		adb(
			"shell",
			"am",
			"start",
			"-a",
			"android.intent.action.SEND",
			"-t",
			"text/plain",
			"--es",
			"android.intent.extra.TEXT",
			`${SHARE_TEXT} (offline)`,
		),
		adb("shell", "cmd", "connectivity", "airplane-mode", "disable"),
	];
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

/** The credential the script presents. The remote listener takes a paired
 *  device's cookie (--cookie, the browser's `lh_device` value) or bearer
 *  (--bearer); the local Next port takes the desktop secret (--secret).
 *  Exported so the tests pin the shapes. */
export function authHeaders({ secret, cookie, bearer } = {}) {
	if (cookie) return { cookie: `lh_device=${cookie}` };
	if (bearer) return { authorization: `Bearer ${bearer}` };
	if (secret) return { "x-learnharness-desktop": secret };
	return {};
}

function parseArgs(argv) {
	const args = { read_only: true, write_probe: false, adb: null, base: null, secret: null, cookie: null, bearer: null };
	for (let i = 0; i < argv.length; i++) {
		const flag = argv[i];
		if (flag === "--write-probe") args.write_probe = true;
		else if (flag === "--read-only") args.read_only = true;
		else if (flag === "--adb") args.adb = argv[++i] ?? null;
		else if (flag === "--base") args.base = argv[++i] ?? null;
		else if (flag === "--secret") args.secret = argv[++i] ?? null;
		else if (flag === "--cookie") args.cookie = argv[++i] ?? null;
		else if (flag === "--bearer") args.bearer = argv[++i] ?? null;
		else {
			console.error(`unknown flag: ${flag}`);
			process.exit(2);
		}
	}
	return args;
}

const stamp = () => `waffle-acceptance-${Math.floor(Date.now() / 1000)}`;

async function fetchJson(url, headers, method = "GET", body) {
	const response = await fetch(url, {
		method,
		headers: {
			accept: "application/json",
			...(body === undefined ? {} : { "content-type": "application/json" }),
			...headers,
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	let parsed = null;
	try {
		parsed = await response.json();
	} catch {
		// a non-JSON body is a finding, not a crash
	}
	return { status: response.status, body: parsed };
}

async function runCheck(check, headers) {
	try {
		const { status } = await fetchJson(check.url, { ...headers, ...(check.headers ?? {}) });
		if (status === check.expect) {
			return { ...check, status: "pass", got: status };
		}
		if (check.optional) {
			return { ...check, status: "skip", got: status, note: check.optionalBecause };
		}
		return { ...check, status: "fail", got: status };
	} catch (error) {
		if (check.optional) {
			return { ...check, status: "skip", got: String(error), note: check.optionalBecause };
		}
		return { ...check, status: "fail", got: String(error) };
	}
}

async function runMatrix(base, headers) {
	const results = [];
	for (const check of buildChecks(base)) {
		const result = await runCheck(check, headers);
		results.push(result);
		console.error(
			`${result.status.toUpperCase().padEnd(4)}  ${result.id.padEnd(24)}  expected ${result.expect} · got ${result.got}${result.note ? ` — ${result.note}` : ""}`,
		);
	}
	return results;
}

/** Run one argv array; exit 0 is PASS, anything else FAIL. */
function runStep(argv) {
	const run = childProcess.spawnSync(argv[0], argv.slice(1), { encoding: "utf8" });
	if (run.error) return { ok: false, detail: String(run.error), stdout: "" };
	return {
		ok: run.status === 0,
		detail: run.status === 0 ? "" : `exit ${run.status} — ${(run.stderr ?? "").split("\n")[0]}`,
		stdout: run.stdout ?? "",
	};
}

/** The device half. A missing apk, a missing adb binary or an absent device
 *  is SKIP, never FAIL. Every step prints PASS/FAIL; the notification-shade
 *  read is judged only when --write-probe armed a reminder. */
async function runAdb(serial, writeProbe) {
	const apks = fs.existsSync("dist-mobile")
		? fs.readdirSync("dist-mobile").filter((file) => file.endsWith(".apk"))
		: [];
	if (apks.length === 0) {
		console.error("SKIP  adb pass — no dist-mobile/*.apk (build the APK first)");
		return "skip";
	}
	if (!runStep(["adb", "version"]).ok) {
		console.error("SKIP  adb pass — adb is not on PATH (ZCODE-KIT §5)");
		return "skip";
	}
	const state = runStep(["adb", "-s", serial, "get-state"]);
	if (!state.ok || state.stdout.trim() !== "device") {
		console.error(`SKIP  adb pass — device ${serial} not connected`);
		return "skip";
	}

	const apk = `dist-mobile/${apks[0]}`;
	fs.mkdirSync(SHOT_DIR, { recursive: true });
	let failures = 0;
	for (const argv of adbCommands(serial, apk)) {
		const label = argv.slice(2, 7).join(" ");
		const step = runStep(argv);
		if (!step.ok) failures++;
		console.error(`${step.ok ? "PASS" : "FAIL"}  ${label}${step.ok ? "" : ` — ${step.detail}`}`);
		// The shade read: with --write-probe a reminder is ~60 s out, so the
		// Waffle notification must be in the dump; without one, an absent
		// notification is the expected quiet state.
		if (argv.includes("notification")) {
			const shows = step.stdout.includes(ANDROID_PACKAGE);
			const verdict = writeProbe ? (shows ? "PASS" : "FAIL") : "INFO";
			if (verdict === "FAIL") failures++;
			console.error(`${verdict}  notification shade ${shows ? "shows" : "does not show"} ${ANDROID_PACKAGE}`);
		}
	}
	return failures === 0 ? "pass" : "fail";
}

/** The three write probes — one entry, one task (with a due date), one
 *  reminder armed ~60 s out — each fetched back after its POST. Prints the
 *  ids for cleanup. Never deletes. Each probe carries its OWN
 *  Idempotency-Key: one key per row, never shared (a shared key is a
 *  replay and would hand back the previous row). */
async function writeProbe(base, headers) {
	const key = stamp();
	const idem = () => ({ "idempotency-key": `${key}-${Math.random().toString(16).slice(2, 8)}` });
	const due = new Date(Date.now() + 86_400_000).toISOString();
	const triggerAt = new Date(Date.now() + 60_000).toISOString();
	const probes = [];

	const entry = await fetchJson(`${base}/api/waffle/entries`, { ...headers, ...idem() }, "POST", {
		text: `${key} — probe entry`,
		chip: "note",
	});
	const entryId = entry.body?.entry?.id;
	probes.push(["entry", entry.status, entryId]);
	if (entryId) {
		// GET /api/waffle/entries/<id> answers the entry itself.
		const back = await fetchJson(`${base}/api/waffle/entries/${entryId}`, headers);
		probes.push(["entry read-back", back.status, back.body?.id === entryId ? "same" : "MISMATCH"]);
	}

	const task = await fetchJson(`${base}/api/waffle/tasks`, { ...headers, ...idem() }, "POST", {
		title: `${key} — probe task`,
		dueAt: due,
	});
	const taskId = task.body?.id;
	probes.push(["task", task.status, taskId]);
	let reminderStatus = 0;
	let reminderId = null;
	if (taskId) {
		const back = await fetchJson(`${base}/api/waffle/tasks/${taskId}`, headers);
		probes.push(["task read-back", back.status, back.body?.id === taskId ? "same" : "MISMATCH"]);
		const reminder = await fetchJson(`${base}/api/waffle/reminders`, { ...headers, ...idem() }, "POST", {
			taskId,
			kind: "absolute",
			triggerAt,
		});
		reminderStatus = reminder.status;
		reminderId = reminder.body?.id ?? null;
		probes.push(["reminder (60 s out)", reminder.status, reminderId]);
		if (reminderId) {
			const back = await fetchJson(`${base}/api/waffle/reminders/${reminderId}`, headers);
			probes.push(["reminder read-back", back.status, back.body?.id === reminderId ? "same" : "MISMATCH"]);
		}
	}

	console.error("write-probe rows (for hand cleanup; the script never deletes):");
	for (const [what, status, id] of probes) {
		console.error(`  ${status}  ${what.padEnd(22)}  ${id ?? "-"}`);
	}
	return { key, ok: probes.every(([, status]) => status >= 200 && status < 300) && reminderStatus !== 0 };
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const secret = args.secret ?? process.env.LH_DESKTOP_API_SECRET;
	if (!args.base) {
		console.error(
			"usage: device-acceptance.mjs --base <origin> [--cookie <lh_device> | --bearer <token> | --secret <host secret>] [--write-probe] [--adb <serial>]",
		);
		process.exit(2);
	}
	const headers = authHeaders({ secret, cookie: args.cookie, bearer: args.bearer });

	const results = await runMatrix(args.base, headers);
	if (args.write_probe) {
		const probe = await writeProbe(args.base, headers);
		results.push({
			id: "write-probe",
			label: "one entry + one task + one reminder",
			status: probe.ok ? "pass" : "fail",
			expect: "3 rows + read-backs",
			got: probe.ok ? "ok" : "failed",
		});
	}
	if (args.adb) {
		const adb = await runAdb(args.adb, args.write_probe);
		results.push({
			id: "adb-pass",
			label: "device pass",
			status: adb,
			expect: "install + grants + launch + capture + intent + airplane",
			got: adb,
		});
	}

	const summary = summarize(results);
	console.error("");
	console.error(`acceptance: ${summary.pass} pass · ${summary.fail} fail · ${summary.skip} skip`);
	process.exit(summary.exitCode);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	main();
}
