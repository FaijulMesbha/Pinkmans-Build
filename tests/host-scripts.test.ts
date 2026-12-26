/**
 * The local snapshot helper (scripts/host/backup.mjs) — the only host-path
 * script left. Its role is backup only: the server-side host deployment
 * scripts are gone and the desktop AppImage is the always-on host.
 *
 * Everything runs in throwaway directories; the backup test builds its own
 * SQLite file.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { resolveBackupOptions } from "../scripts/host/backup.mjs";

const backupScript = path.join(fileURLToPath(new URL("../scripts/host/", import.meta.url)), "backup.mjs");

function tempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true });
}

function runScript(script: string, args: string[], env: Record<string, string> = {}) {
	return spawnSync(process.execPath, [script, ...args], {
		encoding: "utf8",
		timeout: 120_000,
		env: { ...process.env, ...env },
	});
}

describe("host backup", () => {
	it("resolves WAFFLE_BACKUP_DIR and the data directory", () => {
		const resolved = resolveBackupOptions({
			env: { LH_DATA_DIR: "/srv/waffle data", WAFFLE_BACKUP_DIR: "/mnt/backups", NODE_ENV: "test" },
			argv: [],
			home: "/home/waffle",
		}) as { dataDir: string; backupDir: string };
		assert.equal(resolved.dataDir, "/srv/waffle data");
		assert.equal(resolved.backupDir, "/mnt/backups");

		const defaults = resolveBackupOptions({ env: { NODE_ENV: "test" }, argv: [], home: "/home/waffle" }) as {
			dataDir: string;
			backupDir: string;
		};
		assert.equal(defaults.dataDir, "/home/waffle/.config/LearnHarness Waffle/data");
		assert.equal(defaults.backupDir, "/home/waffle/.config/LearnHarness Waffle/data/backups");
	});

	it("calls runBackup into the configured directory", () => {
		const root = tempDir("lh-host-backup-");
		const data = path.join(root, "data");
		const backups = path.join(root, "snapshots");
		fs.mkdirSync(data, { recursive: true });
		const db = new DatabaseSync(path.join(data, "waffle.db"));
		db.exec("CREATE TABLE entries (id TEXT PRIMARY KEY)");
		db.close();
		fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ general: {} }));
		try {
			const result = runScript(backupScript, ["--data-dir", data, "--now", "2026-11-01T12:00:00Z"], {
				WAFFLE_BACKUP_DIR: backups,
			});
			assert.equal(result.status, 0, String(result.stderr));
			assert.match(String(result.stdout), /backup: .*snapshots\/2026-11-01/);
			assert.ok(fs.existsSync(path.join(backups, "2026-11-01", "waffle.db")));
			assert.ok(fs.existsSync(path.join(backups, "2026-11-01", "settings.json")));
		} finally {
			cleanup(root);
		}
	});

	it("fails honestly when there is no database", () => {
		const root = tempDir("lh-host-backup-missing-");
		try {
			const result = runScript(backupScript, ["--data-dir", root], {});
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /no waffle\.db/);
		} finally {
			cleanup(root);
		}
	});
});
