/**
 * WAFFLE BACKUP (segment 02, design §7.1) — one nightly snapshot into
 * `data/backups/<date>/`, and the retention rule that keeps it bounded.
 *
 * WHAT A SNAPSHOT IS
 * - `waffle.db` via `VACUUM INTO`: SQLite writes a consistent, compacted
 *   database file (a plain byte copy of a WAL database can miss committed
 *   pages still in the -wal file; VACUUM INTO cannot).
 * - the JSON stores that share the data directory — `graph/`, `chats/`,
 *   `settings.json` — copied text-wise. JSONL files are LINE-VALIDATED:
 *   complete lines whose JSON parses are kept, a trailing partial line (the
 *   crash signature) is DROPPED and reported on stderr. A line is never
 *   "repaired" or guessed at.
 * - `materials/` (course uploads: the original PDF/PPTX/DOCX plus `text.md`
 *   and `segments.json`), `jobs/` (background job records) and `prompts/`
 *   (user prompt overrides) as REAL recursive copies. These files are
 *   rewritten in place on re-parse, so a hardlink would mutate the snapshot;
 *   without them a restore cannot re-parse a source and loses the chat's
 *   `text_path`, job history and prompt overrides.
 * - `media/` as a HARDLINK mirror: same inode, no second copy of the bytes,
 *   falling back to a real copy only across devices (EXDEV). Media files are
 *   immutable, so sharing the inode is safe.
 *
 * WHAT IS EXCLUDED ON PURPOSE
 * `auth.json` (BYOK keys are re-entered after a restore, per §7.1),
 * `remote-access.json` (its plaintext pairing and guest-invite tokens are
 * host-only secrets; a restore into a fresh data dir mints a new pairing
 * token and devices re-pair), `models/` (re-downloadable), `debug/`
 * (throwaway artifacts) and the backup tree itself. The copy is a whitelist,
 * so nothing else rides along.
 *
 * RETENTION: 14 daily + 6 monthly, deterministic given `now`. Snapshots are
 * date-named (`YYYY-MM-DD`, the host's local date). `pruneBackups` keeps the
 * newest 14 snapshots and, in addition, the newest snapshot of each of the
 * newest 6 calendar months (deduplicated against the daily 14, so the
 * steady-state ceiling is 20 directories). Future-dated directories are
 * left alone — a clock skew must not let a bogus snapshot delete real ones.
 *
 * SYNCHRONOUS IO by design: this is the same idiom as src/store/*, and the
 * host's `backup` helper (segment 17) calls it from a plain Node process.
 */

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface BackupResult {
	/** Absolute path of the dated snapshot directory. */
	dir: string;
	/** Size of the `VACUUM INTO` database snapshot, in bytes. */
	dbBytes: number;
	/** Relative POSIX paths of every file written into `dir` (db first). */
	files: string[];
}

/** Design §7.1: nightly snapshots live beside the data, dated by local day. */
const BACKUP_TIME_ZONE = "Asia/Kuala_Lumpur";
const DAILY_KEEP = 14;
const MONTHLY_KEEP = 6;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` for `now` in the host's local zone (never a UTC slice: a
 *  03:00 KL backup must be dated that morning, not the previous UTC day). */
function localDate(now: Date): string {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: BACKUP_TIME_ZONE,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(now);
	const pick = (type: Intl.DateTimeFormatPartTypes): string =>
		parts.find((part) => part.type === type)?.value ?? "";
	return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

function mkdirp(dir: string): void {
	fs.mkdirSync(dir, { recursive: true });
}

/** Recursively list regular files under `dir`, as sorted POSIX relative paths. */
function walkFiles(dir: string, prefix = ""): string[] {
	if (!fs.existsSync(dir)) return [];
	const out: string[] = [];
	const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
		a.name.localeCompare(b.name),
	);
	for (const entry of entries) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		const abs = path.join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(abs, rel));
		else if (entry.isFile()) out.push(rel);
	}
	return out;
}

/**
 * Line-validate one JSONL file. Complete lines that parse are kept in order;
 * blank and unparseable lines (a crash can leave a trailing partial object)
 * are dropped and reported. Returns the normalised text — one valid line per
 * line, newline-terminated — or "" when nothing valid survives.
 */
function validateJsonl(text: string, relPath: string): string {
	const kept: string[] = [];
	let dropped = 0;
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			JSON.parse(line);
			kept.push(line);
		} catch {
			dropped += 1;
		}
	}
	if (dropped > 0) {
		console.warn(
			`[waffle backup] ${relPath}: dropped ${dropped} invalid JSONL line(s) (never repaired)`,
		);
	}
	return kept.length > 0 ? `${kept.join("\n")}\n` : "";
}

/**
 * Copy the `graph/` and `chats/` trees. `.jsonl` files go through line
 * validation; every other file is copied byte-for-byte (a plain JSON store
 * is read-modify-write and is never "fixed" by a backup).
 */
function copyJsonTree(
	srcDir: string,
	destDir: string,
	prefix: string,
	files: string[],
): void {
	for (const rel of walkFiles(srcDir)) {
		const src = path.join(srcDir, rel);
		const dest = path.join(destDir, rel);
		mkdirp(path.dirname(dest));
		if (rel.endsWith(".jsonl")) {
			const text = fs.readFileSync(src, "utf8");
			fs.writeFileSync(dest, validateJsonl(text, `${prefix}/${rel}`), "utf8");
		} else {
			fs.copyFileSync(src, dest);
		}
		files.push(`${prefix}/${rel}`);
	}
}

/** Copy one JSON store verbatim; report an unparseable one but never repair it. */
function copyJsonFile(src: string, dest: string, rel: string, files: string[]): void {
	if (!fs.existsSync(src)) return;
	const text = fs.readFileSync(src, "utf8");
	try {
		JSON.parse(text);
	} catch {
		console.warn(`[waffle backup] ${rel}: invalid JSON copied verbatim (never repaired)`);
	}
	fs.writeFileSync(dest, text, "utf8");
	files.push(rel);
}

/**
 * Recursively copy a tree with REAL copies (never a hardlink). Used for
 * `materials/`, `jobs/` and `prompts/`, whose files are rewritten in place:
 * a hardlink would let a later re-parse mutate the snapshot too.
 */
function copyTree(srcDir: string, destDir: string, prefix: string, files: string[]): void {
	for (const rel of walkFiles(srcDir)) {
		const src = path.join(srcDir, rel);
		const dest = path.join(destDir, rel);
		mkdirp(path.dirname(dest));
		fs.copyFileSync(src, dest);
		files.push(`${prefix}/${rel}`);
	}
}

/**
 * Hardlink-mirror `data/media/` into the snapshot (design §7.1: same inode,
 * no duplicate bytes). `EXDEV` — the backup dir is on another filesystem —
 * is the only case that falls back to a real copy.
 */
function mirrorMedia(srcDir: string, destDir: string, files: string[]): void {
	for (const rel of walkFiles(srcDir)) {
		const src = path.join(srcDir, rel);
		const dest = path.join(destDir, rel);
		mkdirp(path.dirname(dest));
		try {
			fs.linkSync(src, dest);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
			fs.copyFileSync(src, dest);
		}
		files.push(`media/${rel}`);
	}
}

/**
 * `VACUUM INTO` a single-quote-escaped absolute path. A bound parameter is
 * not reliable for VACUUM INTO's filename, so the statement is built with
 * the standard SQL escape (`'` → `''`); any existing target is deleted first
 * because VACUUM INTO refuses to overwrite.
 */
function vacuumInto(sourceFile: string, targetFile: string): void {
	fs.rmSync(targetFile, { force: true });
	const escaped = targetFile.replace(/'/g, "''");
	const db = new DatabaseSync(sourceFile);
	try {
		// Wait out the live server's writer instead of failing on SQLITE_BUSY.
		db.exec("PRAGMA busy_timeout = 5000");
		db.exec(`VACUUM INTO '${escaped}'`);
	} finally {
		db.close();
	}
}

/**
 * Take one dated snapshot. `dataDir` is the app data directory (config
 * PATHS.data); `backupDir` defaults to `<dataDir>/backups`, and
 * WAFFLE_BACKUP_DIR points it at another disk via the segment-17 host
 * script. Re-running for the same day replaces that day's directory.
 */
export function runBackup(opts: { now: Date; dataDir: string; backupDir?: string }): BackupResult {
	const backupDir = opts.backupDir ?? path.join(opts.dataDir, "backups");
	const dir = path.join(backupDir, localDate(opts.now));
	const files: string[] = [];

	mkdirp(backupDir);
	// A same-day rerun starts clean: a stale media mirror must not survive.
	fs.rmSync(dir, { recursive: true, force: true });
	mkdirp(dir);

	const dbSource = path.join(opts.dataDir, "waffle.db");
	if (!fs.existsSync(dbSource)) {
		throw new Error(`waffle database not found: ${dbSource}`);
	}
	const dbTarget = path.join(dir, "waffle.db");
	vacuumInto(dbSource, dbTarget);
	files.push("waffle.db");

	for (const store of ["graph", "chats"] as const) {
		copyJsonTree(path.join(opts.dataDir, store), path.join(dir, store), store, files);
	}
	for (const store of ["materials", "jobs", "prompts"] as const) {
		copyTree(path.join(opts.dataDir, store), path.join(dir, store), store, files);
	}
	copyJsonFile(
		path.join(opts.dataDir, "settings.json"),
		path.join(dir, "settings.json"),
		"settings.json",
		files,
	);
	// remote-access.json is a host-only secret (plaintext pairing token); it is
	// never snapshotted. A restore mints a new token and devices re-pair.
	mirrorMedia(path.join(opts.dataDir, "media"), path.join(dir, "media"), files);

	return { dir, dbBytes: fs.statSync(dbTarget).size, files };
}

/**
 * Apply the retention rule to `backupDir`: keep the newest `daily` (14)
 * date-named snapshots plus the newest snapshot of each of the newest
 * `monthly` (6) calendar months; delete the rest. Only `YYYY-MM-DD`
 * directories count as snapshots — anything else is left untouched — and
 * future-dated directories are skipped so a clock skew cannot evict real
 * backups. Returns the absolute paths removed, sorted.
 */
export function pruneBackups(
	backupDir: string,
	now: Date,
	daily = DAILY_KEEP,
	monthly = MONTHLY_KEEP,
): string[] {
	if (!fs.existsSync(backupDir)) return [];
	const today = localDate(now);
	const names = fs
		.readdirSync(backupDir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && DATE_RE.test(entry.name) && entry.name <= today)
		.map((entry) => entry.name)
		.sort()
		.reverse();

	const keep = new Set(names.slice(0, Math.max(0, daily)));
	const months = [
		...new Set(names.map((name) => name.slice(0, "YYYY-MM".length))),
	].slice(0, Math.max(0, monthly));
	for (const month of months) {
		const newest = names.find((name) => name.startsWith(`${month}-`));
		if (newest) keep.add(newest);
	}

	const removed = names.filter((name) => !keep.has(name));
	for (const name of removed) fs.rmSync(path.join(backupDir, name), { recursive: true, force: true });
	return removed.map((name) => path.join(backupDir, name));
}
