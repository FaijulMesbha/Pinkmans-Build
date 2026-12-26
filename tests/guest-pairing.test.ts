/**
 * The guest invite (guest-session wave, 2026-11-03) — the registry half:
 * idempotent mint, role-by-secret pairing (owner token → owner, guest
 * invite → guest, garbage → nothing), the status exposure, revocation,
 * and the guestUpstreamPort() env read.
 *
 * Pure registry tests, no listener (the routing half lives in
 * tests/remote-access-guest-routing.test.ts). Hermetic: LH_DATA_DIR → a
 * temp dir, set BEFORE the first server import (the env-at-module-load
 * seam, same harness as tests/remote-access-core.test.ts).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-guest-pairing-"));
process.env.LH_DATA_DIR = DATA_DIR;

let pairDevice: typeof import("../src/server/remote-access.ts").pairDevice;
let createGuestInvite: typeof import("../src/server/remote-access.ts").createGuestInvite;
let revokeGuestInvite: typeof import("../src/server/remote-access.ts").revokeGuestInvite;
let remoteAccessStatus: typeof import("../src/server/remote-access.ts").remoteAccessStatus;
let guestUpstreamPort: typeof import("../src/server/remote-access.ts").guestUpstreamPort;

before(async () => {
	({
		pairDevice,
		createGuestInvite,
		revokeGuestInvite,
		remoteAccessStatus,
		guestUpstreamPort,
	} = await import("../src/server/remote-access.ts"));
});

after(() => {
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

/** Unique device names — the registry is a module singleton for the whole
 *  file run, so tests match devices by the returned token, never by name. */
let seq = 0;
const uniqueName = (base: string): string => `${base} ${++seq}-${Date.now()}`;

describe("createGuestInvite (idempotent mint)", () => {
	it("mints a token and returns the SAME one on every call", () => {
		const first = createGuestInvite();
		assert.match(first, /^[0-9a-f]{24}$/, "12 random bytes, hex");
		const second = createGuestInvite();
		assert.equal(second, first, "re-opening the card never orphans a sent link");
		const third = createGuestInvite();
		assert.equal(third, first);
	});
});

describe("pairDevice roles (which SECRET was presented)", () => {
	it("the owner pairing token pairs an owner device", () => {
		const { pairingToken } = remoteAccessStatus();
		const result = pairDevice(pairingToken, uniqueName("Owner Device"));
		assert.ok(result);
		assert.equal(result!.device.role, "owner");
	});

	it("the guest invite token pairs a GUEST device, kind respected", () => {
		const invite = createGuestInvite();
		const result = pairDevice(invite, uniqueName("Guest Device"), "tablet");
		assert.ok(result);
		assert.equal(result!.device.role, "guest");
		assert.equal(result!.device.kind, "tablet");
	});

	it("a garbage pairing token pairs nothing", () => {
		assert.equal(pairDevice(`not-a-token-${Date.now()}`, uniqueName("Nobody")), null);
	});

	it("the status exposes the live invite token", () => {
		assert.equal(remoteAccessStatus().guestPairingToken, createGuestInvite());
	});
});

describe("revokeGuestInvite", () => {
	it("revokes once, kills pairing with the old token, leaves the owner door intact", () => {
		const guestToken = createGuestInvite();
		const { pairingToken } = remoteAccessStatus();

		assert.equal(revokeGuestInvite(), true);
		assert.equal(
			pairDevice(guestToken, uniqueName("Late Guest")),
			null,
			"outstanding guest links die with the invite",
		);
		const owner = pairDevice(pairingToken, uniqueName("Still Owner"));
		assert.ok(owner, "the owner's own pairing token keeps working");
		assert.equal(owner!.device.role, "owner");
	});

	it("a second revoke is a no-op returning false", () => {
		assert.equal(revokeGuestInvite(), false);
	});

	it("the status reads null again after revocation", () => {
		assert.equal(remoteAccessStatus().guestPairingToken, null);
	});

	it("in guest mode the status exposes no pairing token and pairs nothing (the host owns the ledger)", () => {
		const ownerToken = remoteAccessStatus().pairingToken;
		const original = process.env.LH_GUEST_MODE;
		process.env.LH_GUEST_MODE = "1";
		try {
			const status = remoteAccessStatus();
			assert.equal(status.pairingToken, "");
			assert.deepEqual(status.devices, []);
			assert.equal(pairDevice(ownerToken, "guest-process-device"), null, "the guest process never pairs");
		} finally {
			if (original === undefined) delete process.env.LH_GUEST_MODE;
			else process.env.LH_GUEST_MODE = original;
		}
	});
});

describe("guestUpstreamPort (the LH_GUEST_PORT read)", () => {
	/** Save/restore the env around each probe — the env is deployment truth. */
	function withEnv(value: string | undefined, probe: () => void): void {
		const original = process.env.LH_GUEST_PORT;
		try {
			if (value === undefined) delete process.env.LH_GUEST_PORT;
			else process.env.LH_GUEST_PORT = value;
			probe();
		} finally {
			if (original === undefined) delete process.env.LH_GUEST_PORT;
			else process.env.LH_GUEST_PORT = original;
		}
	}

	it("unset → null (no guest floor on this host)", () => {
		withEnv(undefined, () => assert.equal(guestUpstreamPort(), null));
	});

	it("a valid port reads through", () => {
		withEnv("3090", () => assert.equal(guestUpstreamPort(), 3090));
	});

	it("non-numeric garbage → null", () => {
		withEnv("abc", () => assert.equal(guestUpstreamPort(), null));
	});

	it("a negative port → null", () => {
		withEnv("-1", () => assert.equal(guestUpstreamPort(), null));
	});
});
