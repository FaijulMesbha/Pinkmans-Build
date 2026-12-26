#!/usr/bin/env node
/**
 * `backup` — one nightly snapshot into `data/backups/<date>/` (design §7.1).
 *
 * A local snapshot tool for the machine that runs the AppImage: plain Node,
 * no server process, nothing installed. It calls the real `runBackup` from
 * `src/server/waffle/backup.ts` (VACUUM INTO + line-validated JSONL +
 * hardlinked media), then applies the retention rule (`pruneBackups`).
 *
 * Resolution, most specific first:
 *   dataDir    --data-dir  → $LH_DATA_DIR  → $HOME/.config/LearnHarness Waffle/data
 *   backupDir  --backup-dir → $WAFFLE_BACKUP_DIR → <dataDir>/backups
 *
 * Run it from a checkout: `node scripts/host/backup.mjs`. It reads the backup
 * module from `src/` (or from a copy beside this file).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Parse `--flag`, `--key value`, and `--key=value` into a plain object.
 * A bare `-h`/`--help` sets `help: true`. Deliberately tiny — no dependency.
 */
export function parseArgs(argv) {
	const out = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "-h" || arg === "--help") {
			out.help = true;
			continue;
		}
		if (!arg.startsWith("--")) {
			out._ = [...(out._ ?? []), arg];
			continue;
		}
		const body = arg.slice(2);
		const eq = body.indexOf("=");
		if (eq >= 0) {
			out[body.slice(0, eq)] = body.slice(eq + 1);
			continue;
		}
		const next = argv[i + 1];
		if (next !== undefined && !next.startsWith("--")) {
			out[body] = next;
			i += 1;
		} else {
			out[body] = true;
		}
	}
	return out;
}

const args = parseArgs(process.argv.slice(2));

if (args.help) {
	console.log(`Usage: node scripts/host/backup.mjs [--data-dir DIR] [--backup-dir DIR] [--now ISO]

Defaults: data dir from $LH_DATA_DIR (else $HOME/.config/LearnHarness Waffle/data),
backup dir from $WAFFLE_BACKUP_DIR (else <data dir>/backups). --now is a test seam.`);
	process.exit(0);
}

/** Pure resolution (exported for tests). */
export function resolveBackupOptions({ env = process.env, argv = process.argv.slice(2), home = os.homedir() } = {}) {
	const parsed = parseArgs(argv);
	const dataDir = path.resolve(
		String(parsed["data-dir"] ?? env.LH_DATA_DIR?.trim() ?? path.join(home, ".config", "LearnHarness Waffle", "data")),
	);
	const backupDir = path.resolve(
		String(parsed["backup-dir"] ?? env.WAFFLE_BACKUP_DIR?.trim() ?? path.join(dataDir, "backups")),
	);
	const now = parsed.now !== undefined ? new Date(String(parsed.now)) : new Date();
	if (Number.isNaN(now.getTime())) throw new Error(`invalid --now: ${String(parsed.now)}`);
	return { dataDir, backupDir, now };
}

/** The backup module: a copy beside this file, or the repo source. */
async function loadBackupModule() {
	const candidates = [
		path.join(import.meta.dirname, "backup.ts"),
		path.join(import.meta.dirname, "..", "..", "src", "server", "waffle", "backup.ts"),
	];
	const found = candidates.find((candidate) => fs.existsSync(candidate));
	if (!found) throw new Error(`backup.ts not found (looked in: ${candidates.join(", ")})`);
	return import(found);
}

async function main() {
	const { runBackup, pruneBackups } = await loadBackupModule();
	const { dataDir, backupDir, now } = resolveBackupOptions();
	if (!fs.existsSync(path.join(dataDir, "waffle.db"))) {
		throw new Error(`no waffle.db under ${dataDir} — set --data-dir or LH_DATA_DIR`);
	}
	const result = runBackup({ now, dataDir, backupDir });
	const pruned = pruneBackups(backupDir, now);
	console.log(`backup: ${result.dir}`);
	console.log(`backup: waffle.db ${result.dbBytes} bytes, ${result.files.length} files`);
	if (pruned.length > 0) console.log(`backup: pruned ${pruned.length} expired snapshot(s)`);
}

const invokedDirectly =
	process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
	main().catch((error) => {
		console.error(`[backup] ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	});
}
