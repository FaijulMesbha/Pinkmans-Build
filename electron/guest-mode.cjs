"use strict";

/**
 * GUEST AUTO-SPAWN (guest-session wave follow-up, 2026-11-06).
 *
 * The remote listener proxies guest-role devices to 127.0.0.1:<LH_GUEST_PORT>
 * (src/server/remote-access.ts). Nothing used to start that second server,
 * so guests got 503. This module owns the child: the SAME standalone server
 * entry, its OWN data dir (userData/data-guest), the SHARED auth file and
 * desktop secret, and NO listener env — guest mode already refuses to bind
 * (decision #49), but the env is built from a clean base anyway so a stray
 * LH_REMOTE_ALLOW_LAN/LH_PUBLIC_PORT can never reach it.
 *
 * Shared-backend env: the owner exports its graph view to
 * data/graph/shared-snapshot.json (src/server/shared-graph.ts);
 * LH_SHARED_GRAPH_FILE points the guest at it.
 *
 * Failures are the caller's to log: spawning or exiting must never take the
 * primary server or the window down.
 */

const { spawn } = require("node:child_process");

/** The guest child's env: everything a server needs, nothing that binds. */
function guestSpawnEnv({ base, port, dataDir, authFile, secret, sharedGraphFile }) {
	return {
		...base,
		ELECTRON_RUN_AS_NODE: "1",
		NODE_ENV: "production",
		PORT: String(port),
		HOSTNAME: "127.0.0.1",
		LH_DATA_DIR: dataDir,
		LH_AUTH_FILE: authFile,
		LH_DESKTOP_SERVER: "1",
		LH_DESKTOP_API_SECRET: secret,
		LH_GUEST_MODE: "1",
		LH_SHARED_GRAPH_FILE: sharedGraphFile,
		// Leftover of the retired local model stack: a stray value in the base
		// env must not reach the guest.
		WAFFLE_MODELS_DIR: undefined,
		// No listener, no tunnel front on the guest process.
		LH_REMOTE_ALLOW_LAN: undefined,
		LH_PUBLIC_PORT: undefined,
		LH_PUBLIC_ORIGIN: undefined,
	};
}

/**
 * Spawn the guest server. Returns the child immediately (never throws —
 * a sync spawn failure is logged and resolves null) so boot never waits on
 * it. `appendLog` gets the child's stdout/stderr lines; an exit only logs
 * and clears the handle.
 */
function startGuestServer({ serverEntry, cwd, env, appendLog, spawnImpl = spawn }) {
	let child;
	try {
		child = spawnImpl(process.execPath, [serverEntry], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
	} catch (err) {
		appendLog(`guest server spawn failed: ${err?.message ?? err} — guest devices keep 503ing`);
		return null;
	}
	const fwd = (buf) => buf.toString().trimEnd().split("\n").forEach((l) => l && appendLog(`guest: ${l}`));
	child.stdout?.on("data", fwd);
	child.stderr?.on("data", fwd);
	child.on("error", (err) => appendLog(`guest server error: ${err?.message ?? err} — guest devices keep 503ing`));
	child.on("exit", (code, signal) => appendLog(`guest server exited (code=${code} signal=${signal})`));
	return child;
}

module.exports = { guestSpawnEnv, startGuestServer };
