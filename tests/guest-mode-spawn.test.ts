/**
 * Guest auto-spawn (guest-session wave follow-up, 2026-11-06): the env the
 * Electron shell hands the second server child, and the failure posture of
 * startGuestServer (a sync spawn throw must not propagate).
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { it } from "node:test";

const require = createRequire(import.meta.url);
const { guestSpawnEnv, startGuestServer } = require("../electron/guest-mode.cjs") as {
	guestSpawnEnv: (input: Record<string, unknown>) => Record<string, string | undefined>;
	startGuestServer: (input: Record<string, unknown>) => unknown;
};

it("guest env: own loopback port + data dir, shared auth/secret, guest flag, no listener env", () => {
	const env = guestSpawnEnv({
		base: { PATH: "/bin", LH_REMOTE_ALLOW_LAN: "1", LH_PUBLIC_PORT: "8443", LH_GUEST_MODE: undefined },
		port: 4242,
		dataDir: "/u/data-guest",
		authFile: "/u/auth.json",
		secret: "s".repeat(64),
		sharedGraphFile: "/u/data/graph/shared-snapshot.json",
	});
	assert.equal(env.PORT, "4242");
	assert.equal(env.HOSTNAME, "127.0.0.1");
	assert.equal(env.LH_DATA_DIR, "/u/data-guest");
	assert.equal(env.LH_AUTH_FILE, "/u/auth.json");
	assert.equal(env.LH_DESKTOP_API_SECRET, "s".repeat(64));
	assert.equal(env.LH_GUEST_MODE, "1");
	assert.equal(env.LH_SHARED_GRAPH_FILE, "/u/data/graph/shared-snapshot.json");
	assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
	assert.equal(env.NODE_ENV, "production");
	assert.equal(env.LH_REMOTE_ALLOW_LAN, undefined, "guest never binds the LAN");
	assert.equal(env.LH_PUBLIC_PORT, undefined, "guest never starts a tunnel front");
	assert.equal(env.PATH, "/bin", "the base env rides along");
});

it("guest env: no WAFFLE_MODELS_DIR, even when the base env carries one", () => {
	const env = guestSpawnEnv({
		base: { PATH: "/bin", WAFFLE_MODELS_DIR: "/stray/models" },
		port: 4242,
		dataDir: "/u/data-guest",
		authFile: "/u/auth.json",
		secret: "s".repeat(64),
		sharedGraphFile: "/u/data/graph/shared-snapshot.json",
	});
	assert.equal(env.WAFFLE_MODELS_DIR, undefined, "the local model stack is gone; nothing may pool models");
});

it("startGuestServer: a throwing spawn is logged and returns null, never throws", () => {
	const lines: string[] = [];
	const child = startGuestServer({
		serverEntry: "/x/server.js",
		cwd: "/x",
		env: {},
		appendLog: (line: string) => lines.push(line),
		spawnImpl: () => {
			throw new Error("EACCES");
		},
	});
	assert.equal(child, null);
	assert.equal(lines.length, 1);
	assert.match(lines[0] ?? "", /spawn failed: EACCES/);
});

it("startGuestServer: forwards child output to the log and keeps the handle", () => {
	const lines: string[] = [];
	const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
	const returned = startGuestServer({
		serverEntry: "/x/server.js",
		cwd: "/x",
		env: {},
		appendLog: (line: string) => lines.push(line),
		spawnImpl: () => child,
	});
	assert.equal(returned, child);
	child.stdout.emit("data", Buffer.from("Ready in 10ms\n"));
	child.stderr.emit("data", Buffer.from("warn: x\n"));
	assert.deepEqual(lines, ["guest: Ready in 10ms", "guest: warn: x"]);
});
