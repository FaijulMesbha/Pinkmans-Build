/**
 * Segment 27 · task 27.4 — the one acceptance script, its pure halves.
 *
 * The CLI half (fetching, adb execution) is guarded behind the
 * `import.meta.url` check; what the test pins is what later waves and the
 * conductor's final run depend on: the matrix's stable ids, the summary's
 * arithmetic (non-zero exit ONLY on fail), and the adb command builder's
 * exact ordered steps. No network, no device.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const {
	ANDROID_PACKAGE,
	adbCommands,
	authHeaders,
	buildChecks,
	summarize,
} = await import("../scripts/device-acceptance.mjs");

const BASE = "http://127.0.0.1:3080";

describe("buildChecks(base)", () => {
	const checks = buildChecks(BASE);

	it("returns the full matrix with stable ids, in reading order", () => {
		assert.deepEqual(
			checks.map((check) => check.id),
			[
				"entries",
				"tasks",
				"projects",
				"labels",
				"views",
				"schedule",
				"notifications",
				"ml-status",
				"academic-courses",
				"insights",
				"calendar-status",
				"search-keyword-arabic",
				"search-meaning",
				"remote-access-host-only",
			],
		);
	});

	it("aims every check at the given base — the script is origin-agnostic", () => {
		for (const check of checks) {
			assert.ok(check.url.startsWith(BASE), `${check.id} targets the base`);
			assert.ok(!("method" in check), "the read-only matrix is all GETs (no method overrides)");
		}
	});

	it("keeps the brief's exact paths and query shapes", () => {
		const urlOf = (id: string) => checks.find((check) => check.id === id)?.url;
		assert.equal(urlOf("entries"), `${BASE}/api/waffle/entries?limit=1`);
		assert.equal(urlOf("tasks"), `${BASE}/api/waffle/tasks?limit=1`);
		assert.equal(urlOf("ml-status"), `${BASE}/api/waffle/ml/status`);
		assert.equal(urlOf("academic-courses"), `${BASE}/api/waffle/academic/courses`);
		assert.equal(urlOf("calendar-status"), `${BASE}/api/waffle/calendar/status`);
		assert.equal(urlOf("search-keyword-arabic"), `${BASE}/api/waffle/search?q=${encodeURIComponent("كتاب")}`);
		assert.equal(urlOf("search-meaning"), `${BASE}/api/waffle/search?q=buku&mode=meaning`);
	});

	it("satisfies the routes' own validation — schedule takes a window, notifications an instant", () => {
		// Deviation #39: the routes 400 without these (verified live against a
		// scratch instance), so the matrix speaks their contract.
		const schedule = new URL(checks.find((check) => check.id === "schedule")?.url ?? "");
		const from = schedule.searchParams.get("from");
		const to = schedule.searchParams.get("to");
		assert.ok(from && to && !Number.isNaN(Date.parse(from)) && !Number.isNaN(Date.parse(to)), "from/to are ISO instants");
		assert.ok(Date.parse(to!) > Date.parse(from!), "the window runs forward");

		const notifications = new URL(checks.find((check) => check.id === "notifications")?.url ?? "");
		const since = notifications.searchParams.get("since");
		assert.ok(since && !Number.isNaN(Date.parse(since)), "since is an ISO instant (the epoch, standing in for since=0)");
		assert.equal(notifications.pathname, "/api/waffle/notifications");
	});

	it("declares the owner-setup checks optional — they SKIP, never FAIL", () => {
		for (const id of ["ml-status", "calendar-status"]) {
			const check = checks.find((row) => row.id === id);
			assert.equal(check?.optional, true, `${id} is optional (missing models/Google setup)`);
		}
		assert.equal(
			checks.filter((check) => check.optional).length,
			2,
			"nothing else may quietly become optional",
		);
	});

	it("pins the host-only door: /api/remote-access expects 404 through the forwarded mark", () => {
		const check = checks.find((row) => row.id === "remote-access-host-only");
		assert.equal(check?.expect, 404);
		assert.equal((check?.headers ?? {})["x-lh-forwarded"], "1");
	});
});

describe("summarize(results)", () => {
	const row = (id: string, status: "pass" | "fail" | "skip") => ({ id, status });

	it("counts pass/fail/skip", () => {
		const summary = summarize([row("a", "pass"), row("b", "pass"), row("c", "fail"), row("d", "skip")]);
		assert.deepEqual({ pass: summary.pass, fail: summary.fail, skip: summary.skip }, { pass: 2, fail: 1, skip: 1 });
	});

	it("exits non-zero only on a fail — a skip is an honest not-set-up", () => {
		assert.equal(summarize([row("a", "pass")]).exitCode, 0);
		assert.equal(summarize([row("a", "skip"), row("b", "pass")]).exitCode, 0);
		assert.equal(summarize([row("a", "fail")]).exitCode, 1);
		assert.equal(summarize([]).exitCode, 0);
	});
});

describe("adbCommands(serial, apk)", () => {
	const steps = adbCommands("TABSERIAL", "dist-mobile/waffle.apk");

	it("returns argv arrays — every one a plain adb -s <serial> invocation", () => {
		assert.ok(steps.length >= 10, "the full ordered pass");
		for (const argv of steps) {
			assert.ok(Array.isArray(argv), "an argv array, not a string");
			assert.equal(argv[0], "adb");
			assert.deepEqual(argv.slice(1, 3), ["-s", "TABSERIAL"], "every step targets the serial");
		}
	});

	it("runs the brief's steps in order: install → grants → launch → capture → shade → intent → airplane", () => {
		const flat = steps.map((argv) => argv.join(" "));
		assert.equal(flat[0], `adb -s TABSERIAL install -r dist-mobile/waffle.apk`, "install -r first");
		assert.ok(
			flat.some((line) => line.includes("pm grant") && line.includes(ANDROID_PACKAGE) && line.includes("android.permission.POST_NOTIFICATIONS")),
			"notifications are granted",
		);
		assert.ok(flat.some((line) => line.includes(`appops set ${ANDROID_PACKAGE} SCHEDULE_EXACT_ALARM allow`)), "exact alarms allowed");
		assert.ok(flat.some((line) => line.includes(`dumpsys deviceidle whitelist +${ANDROID_PACKAGE}`)), "battery optimization escaped");
		assert.ok(flat.some((line) => line.includes(`am force-stop ${ANDROID_PACKAGE}`)), "force-stop before launch");
		assert.ok(flat.some((line) => line.includes(`am start -n ${ANDROID_PACKAGE}/.MainActivity`)), "the app launches");
		assert.ok(flat.some((line) => line.includes("screencap")), "a screenshot is taken");
		assert.ok(
			steps.some((argv) => argv.at(-1)?.includes("docs/superpowers/progress/shots/")),
			"the screenshot lands in the shots dir",
		);
		assert.ok(flat.some((line) => line.includes("dumpsys notification --noredact")), "the shade is read");
		const send = flat.find((line) => line.includes("android.intent.action.SEND"));
		assert.ok(send, "the share intent is sent");
		assert.ok(send.includes("--es android.intent.extra.TEXT"), "EXTRA_TEXT carries the text");
		assert.ok(flat.some((line) => line.endsWith("airplane-mode enable")), "airplane ON for the offline capture");
		assert.ok(flat.some((line) => line.endsWith("airplane-mode disable")), "airplane restored after it");
	});

	it("never deletes anything — no uninstall, no pm clear, no rm", () => {
		for (const argv of steps) {
			const line = argv.join(" ");
			for (const banned of ["uninstall", "pm clear", " rm ", "shell rm"]) {
				assert.ok(!line.includes(banned), `no "${banned}" in the device pass`);
			}
		}
	});
});

describe("authHeaders (the credential the script presents)", () => {
	it("pairs the cookie/bearer the listener accepts, and the desktop secret for the local port", () => {
		assert.deepEqual(authHeaders({ cookie: "abc", bearer: "zzz", secret: "s".repeat(64) }), {
			cookie: "lh_device=abc",
		});
		assert.deepEqual(authHeaders({ bearer: "zzz" }), { authorization: "Bearer zzz" });
		assert.deepEqual(authHeaders({ secret: "s".repeat(64) }), { "x-learnharness-desktop": "s".repeat(64) });
		assert.deepEqual(authHeaders({}), {}, "no credential = no header (the pairing page still answers)");
	});
});
