/**
 * The SHARED GRAPH WRITER (guest-session wave, 2026-11-03) — the owner
 * process's export pass: syncSharedGraphOnce() writes the assembled graph
 * view to data/graph/shared-snapshot.json (tmp+rename atomic) exactly when
 * graphRevision() (the ledgers' max mtime) has moved since the last
 * SUCCESSFUL export, refuses in guest mode, and stamps the revision only
 * after a successful write.
 *
 * Hermetic: LH_DATA_DIR → a temp dir, set BEFORE the first import
 * (SHARED_SNAPSHOT_FILE binds to PATHS.graph at module load). The timer
 * (startSharedGraphSync) is deliberately NOT started here — the pass
 * itself is what's under test.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-shared-graph-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { SHARED_SNAPSHOT_FILE, syncSharedGraphOnce } = await import("../src/server/shared-graph.ts");

after(() => {
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

/** Force a ledger's mtime forward by an explicit margin — fs timestamp
 *  granularity varies (coarse mtime would make a plain append read as
 *  "no change"), and utimes is deterministic. */
function bumpLedgerMtime(file: string, byMs = 100): void {
	const current = fs.statSync(file).mtimeMs;
	const next = new Date(current + byMs);
	fs.utimesSync(file, next, next);
}

interface SharedPayload {
	revision: number;
	writtenAt: string;
	snapshot: { nodes: unknown[] };
}

function readSnapshotFile(): SharedPayload {
	return JSON.parse(fs.readFileSync(SHARED_SNAPSHOT_FILE, "utf-8")) as SharedPayload;
}

describe("syncSharedGraphOnce (the owner-side export pass)", () => {
	it("the FIRST pass writes even at revision 0 (lastRevision starts at -1)", () => {
		// No ledger exists in the fresh tmp dir yet → graphRevision() is 0.
		// The first sync must still write: the "nothing changed" door only
		// applies AFTER a successful export.
		assert.equal(fs.existsSync(SHARED_SNAPSHOT_FILE), false, "nothing written yet");
		const written = syncSharedGraphOnce();
		assert.equal(typeof written, "number", "revision 0 is a real first export");
		assert.equal(fs.existsSync(SHARED_SNAPSHOT_FILE), true);

		const payload = readSnapshotFile();
		assert.equal(typeof payload.revision, "number");
		assert.equal(typeof payload.writtenAt, "string");
		assert.ok(payload.writtenAt.length > 0);
		assert.equal(typeof payload.snapshot, "object");
		assert.ok(Array.isArray(payload.snapshot.nodes), "the snapshot carries the node list");
		assert.equal(payload.revision, written);
	});

	it("a second immediate pass returns null (no change) and is a no-op", () => {
		assert.equal(syncSharedGraphOnce(), null);
		// No mtime assert: coarse fs timestamps could flatter or flunk it —
		// the null return IS the contract ("nothing changed").
	});

	it("a moved ledger mtime (the fs counter) triggers a rewrite with the new revision", () => {
		const ledger = path.join(PATHS.graph, "nodes.jsonl");
		fs.appendFileSync(ledger, `${JSON.stringify({ id: "n-test", label: "bumped" })}\n`, "utf-8");
		bumpLedgerMtime(ledger);

		const written = syncSharedGraphOnce();
		assert.equal(typeof written, "number");
		assert.ok(written! > 0, "the ledger's mtime IS the revision now");

		const payload = readSnapshotFile();
		assert.equal(payload.revision, written, "the file carries exactly the revision written");
		// And it settled: the NEXT pass is a no-op again.
		assert.equal(syncSharedGraphOnce(), null);
	});

	it("GUEST MODE refuses: null return, the export file is never touched", () => {
		// A "fresh" state for the guest probe: the file is absent again, so
		// any write would be visible as a new file.
		fs.rmSync(SHARED_SNAPSHOT_FILE, { force: true });
		const original = process.env.LH_GUEST_MODE;
		try {
			process.env.LH_GUEST_MODE = "1";
			assert.equal(syncSharedGraphOnce(), null, "the mirror never re-exports itself");
			assert.equal(fs.existsSync(SHARED_SNAPSHOT_FILE), false, "guest mode wrote nothing");
		} finally {
			if (original === undefined) delete process.env.LH_GUEST_MODE;
			else process.env.LH_GUEST_MODE = original;
		}
	});
});
