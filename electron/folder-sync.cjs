"use strict";

/**
 * FOLDER SYNC (owner, 2026-11-03) — watch one folder at startup and import
 * every new or changed document into this install's graph.
 *
 * Lives in the Electron main process because that is where the owner's
 * filesystem is: the Next server runs next to it on loopback, but a browser
 * on the host (or a phone) can never read the laptop's Documents folder.
 *
 * Contract:
 *   - configuration in `userData/folder-sync.json`; per-file signatures in
 *     `userData/folder-sync-state.json` (mtime+size, not a content hash —
 *     cheap to compute, and re-imports are idempotent by source path).
 *   - ONE file in flight at a time; the server's extraction semaphore is
 *     three-wide but a startup sync should not stampede a provider.
 *   - a file whose signature is unchanged since its last SUCCESSFUL import
 *     is skipped; a failure leaves the signature untouched so the next run
 *     retries it.
 *   - the subject is the first folder under the sync root
 *     (`Uni/Bahasa Melayu/Week 1.pdf` → "Bahasa Melayu"), so the graph's
 *     subject toggles group documents the way the owner files them.
 *   - only the parseable formats are considered; hidden dirs, node_modules
 *     and symlinks are skipped; files over 60 MB are reported, not uploaded.
 *
 * The HTTP call carries the per-launch desktop secret, exactly like the
 * renderer's requests: this process is the trusted local client.
 */

const fs = require("node:fs");
const path = require("node:path");

const CONFIG_FILE = "folder-sync.json";
const STATE_FILE = "folder-sync-state.json";
const MAX_FILE_BYTES = 60 * 1024 * 1024;
const MAX_FILES_PER_RUN = 400;
const EXTENSIONS = new Set([".pdf", ".pptx", ".docx", ".html", ".htm", ".md", ".markdown", ".txt"]);

/** The folder that names a document's subject. `Uni/Bahasa Melayu/x.pdf`
 *  (root = Uni) → "Bahasa Melayu"; a file at the root has no subject but
 *  still imports under "Unsorted" so it appears in the toggles. */
function subjectForPath(relativePath) {
	const parts = relativePath.split("/").filter(Boolean);
	if (parts.length >= 2) return parts[0];
	return "Unsorted";
}

function isSyncableFile(relativePath) {
	const extension = path.extname(relativePath).toLowerCase();
	if (!EXTENSIONS.has(extension)) return false;
	return !relativePath.split("/").some((part) => part.startsWith(".") || part === "node_modules");
}

/** A recursive file list, relative to root, without following symlinks. */
function walkFiles(root) {
	const out = [];
	const visit = (directory) => {
		let entries;
		try {
			entries = fs.readdirSync(directory, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (out.length >= MAX_FILES_PER_RUN) return;
			if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
			const full = path.join(directory, entry.name);
			if (entry.isSymbolicLink()) continue;
			if (entry.isDirectory()) {
				visit(full);
				continue;
			}
			if (!entry.isFile()) continue;
			const relative = path.relative(root, full).split(path.sep).join("/");
			if (isSyncableFile(relative)) out.push(relative);
		}
	};
	visit(root);
	return out.sort((a, b) => a.localeCompare(b));
}

function readJson(file, fallback) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return fallback;
	}
}

function writeJson(file, value) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const temporary = `${file}.tmp-${process.pid}`;
	fs.writeFileSync(temporary, JSON.stringify(value, null, "\t"), "utf8");
	fs.renameSync(temporary, file);
}

function createFolderSync({ directory, serverUrl, secret, bearer = null, onChange = () => {} }) {
	const configPath = path.join(directory, CONFIG_FILE);
	const statePath = path.join(directory, STATE_FILE);
	const config = { enabled: false, folder: null, ...readJson(configPath, {}) };
	let state = readJson(statePath, {});
	let running = false;
	let items = [];
	let lastRun = null;

	const status = () => ({
		enabled: config.enabled === true,
		folder: typeof config.folder === "string" ? config.folder : null,
		running,
		lastRun,
		items: items.slice(-40),
	});

	const emit = () => onChange(status());

	const setItem = (item) => {
		items = [...items.filter((entry) => entry.path !== item.path), item];
		emit();
	};

	const saveConfig = (patch) => {
		const previousFolder = config.folder;
		if (typeof patch.enabled === "boolean") config.enabled = patch.enabled;
		if (typeof patch.folder === "string" || patch.folder === null) config.folder = patch.folder;
		writeJson(configPath, { enabled: config.enabled, folder: config.folder });
		// A different root means different relative names; old signatures
		// would suppress the new folder's first import.
		if (config.folder !== previousFolder) {
			state = {};
			writeJson(statePath, state);
			items = [];
		}
		emit();
		return status();
	};

	const postOne = async (relativePath, subject) => {
		const absolute = path.join(config.folder, relativePath);
		const stat = await fs.promises.stat(absolute);
		if (stat.size > MAX_FILE_BYTES) {
			return { ok: false, error: `over the 60 MB limit (${Math.round(stat.size / 1_048_576)} MB)` };
		}
		const bytes = await fs.promises.readFile(absolute);
		const form = new FormData();
		form.append("files", new Blob([bytes]), path.basename(relativePath));
		form.append("paths", relativePath);
		form.append("subject", subject);
		const headers = {};
		// Local installs authenticate with the per-launch desktop secret;
		// CLIENT MODE posts to the main host through its listener with the
		// device token (Node fetch shares no cookie jar — Bearer is the
		// listener's presented-credential seam).
		if (secret) headers["x-learnharness-desktop"] = secret;
		if (bearer) headers.authorization = `Bearer ${bearer}`;
		const response = await fetch(`${serverUrl}/api/graph/import`, {
			method: "POST",
			headers,
			body: form,
			signal: AbortSignal.timeout(180_000),
		});
		const body = await response.json().catch(() => null);
		if (!response.ok) {
			const detail =
				body && typeof body === "object" && typeof body.error === "string" ? `: ${body.error}` : "";
			return { ok: false, error: `HTTP ${response.status}${detail}` };
		}
		const result = body && Array.isArray(body.results) ? body.results[0] : undefined;
		if (!result || result.ok !== true) {
			return { ok: false, error: (result && result.error) || "the import returned no success row" };
		}
		return { ok: true, stats: result.stats };
	};

	const syncNow = async () => {
		if (running) return status();
		if (typeof config.folder !== "string" || config.folder === "") {
			return status();
		}
		if (!fs.existsSync(config.folder)) {
			lastRun = { at: new Date().toISOString(), imported: 0, failed: 0, skipped: 0, error: "folder not found" };
			emit();
			return status();
		}
		running = true;
		emit();
		let imported = 0;
		let failed = 0;
		let skipped = 0;
		try {
			const files = walkFiles(config.folder);
			const present = new Set(files);
			// Forget deleted files so re-adding one imports it again.
			let pruned = false;
			for (const key of Object.keys(state)) {
				if (!present.has(key)) {
					delete state[key];
					pruned = true;
				}
			}
			if (pruned) writeJson(statePath, state);
			for (const relativePath of files) {
				const absolute = path.join(config.folder, relativePath);
				const stat = await fs.promises.stat(absolute).catch(() => null);
				if (stat === null) continue;
				const signature = `${stat.mtimeMs}:${stat.size}`;
				if (state[relativePath] && state[relativePath].signature === signature) {
					skipped += 1;
					continue;
				}
				const subject = subjectForPath(relativePath);
				setItem({ path: relativePath, name: path.basename(relativePath), subject, status: "importing", at: new Date().toISOString() });
				try {
					const result = await postOne(relativePath, subject);
					if (result.ok) {
						state[relativePath] = { signature, importedAt: new Date().toISOString() };
						writeJson(statePath, state);
						imported += 1;
						setItem({ path: relativePath, name: path.basename(relativePath), subject, status: "done", nodes: result.stats?.nodes, at: new Date().toISOString() });
					} else {
						failed += 1;
						setItem({ path: relativePath, name: path.basename(relativePath), subject, status: "failed", error: result.error, at: new Date().toISOString() });
					}
				} catch (error) {
					failed += 1;
					setItem({
						path: relativePath,
						name: path.basename(relativePath),
						subject,
						status: "failed",
						error: error instanceof Error ? error.message : String(error),
						at: new Date().toISOString(),
					});
				}
			}
			lastRun = { at: new Date().toISOString(), imported, failed, skipped };
		} finally {
			running = false;
			emit();
		}
		return status();
	};

	return {
		status,
		configure: saveConfig,
		syncNow,
		/** Startup: only when enabled and a folder is configured. */
		start: async () => {
			if (config.enabled && typeof config.folder === "string") await syncNow();
		},
	};
}

module.exports = {
	createFolderSync,
	isSyncableFile,
	subjectForPath,
	walkFiles,
	EXTENSIONS,
	MAX_FILE_BYTES,
};
