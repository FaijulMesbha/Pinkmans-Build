#!/usr/bin/env node
/**
 * Wave runner for Waffle Core.
 *
 *   node _wave.mjs list
 *   node _wave.mjs start  W0 [--dry-run]   # create one worktree per segment
 *   node _wave.mjs finish W0 [--dry-run]   # merge, deviations, roll-up, full gates
 *
 * `start` never touches the main tree except to write the wave manifest.
 * `finish` merges the wave's branches into waffle/main, appends deviations to
 * docs/waffle.md, regenerates the roll-up table, runs the full gates and commits
 * the docs. Conflicts are a bug in OWNERSHIP.md: it stops and prints them.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../../..");
const WT_ROOT = path.resolve(APP, "../wt");
const MOBILE = path.resolve(APP, "../mobile");
const PROGRESS = path.join(APP, "docs/superpowers/progress");
const MANIFEST_DIR = path.join(PROGRESS, "waves");

const SEGMENTS = {
	"01": { slug: "01-doors", name: "Doors", repo: "app" },
	"02": { slug: "02-data-layer", name: "Data layer", repo: "app" },
	"03": { slug: "03-parser", name: "Parser", repo: "app" },
	"04": { slug: "04-recurrence", name: "Recurrence", repo: "app" },
	"05": { slug: "05-capture-api", name: "Capture API", repo: "app" },
	"06": { slug: "06-capture-ui", name: "Capture UI + outbox", repo: "app" },
	"07": { slug: "07-media", name: "Media", repo: "app" },
	"08": { slug: "08-ml-worker", name: "ML worker", repo: "app" },
	"09": { slug: "09-task-api", name: "Task API", repo: "app" },
	"10": { slug: "10-task-ui", name: "Task UI", repo: "app" },
	"11": { slug: "11-scheduler", name: "Scheduler", repo: "app" },
	"12": { slug: "12-google-calendar", name: "Google Calendar", repo: "app" },
	"13": { slug: "13-academic-api", name: "Academic API", repo: "app" },
	"14": { slug: "14-academic-ui", name: "Academic UI", repo: "app" },
	"15": { slug: "15-search", name: "Search", repo: "app" },
	"16": { slug: "16-insights", name: "Insights", repo: "app" },
	"17": { slug: "17-deployment", name: "Host deployment", repo: "app" },
	"18": { slug: "18-android-notifications", name: "Android notifications", repo: "mobile" },
	"19": { slug: "19-android-capture", name: "Android capture/voice", repo: "mobile" },
	"20": { slug: "20-android-widgets", name: "Android widget/geofence", repo: "mobile" },
	"21": { slug: "21-hardening", name: "Hardening", repo: "app" },
	"22": { slug: "22-multilingual", name: "Multilingual text core", repo: "app" },
	"23": { slug: "23-materials", name: "Course material", repo: "app" },
	"24": { slug: "24-language-teaching", name: "Language-aware teaching", repo: "app" },
	"25": { slug: "25-study-plan", name: "Study-plan import", repo: "app" },
	"26": { slug: "26-gaps", name: "App-side gap closure", repo: "app" },
	"27": { slug: "27-device-parity", name: "Device parity (tablet, PWA, acceptance)", repo: "app" },
};

const WAVES = {
	W0: ["02", "03"],
	W1: ["04", "05"],
	W2: ["06", "09"],
	W3: ["07", "11", "13"],
	W4: ["08", "10", "12"],
	W5: ["14", "15", "16"],
	W6: ["17"],
	W7: ["22"],
	W8: ["23"],
	W9: ["24"],
	W10: ["25"],
	W11: ["26"],
	W12: ["21"],
	W13: ["27"],
	W14: ["19"],
	W15: ["20"],
};

const NEXT = {
	W0: "W1 — 04 recurrence ∥ 05 capture API",
	W1: "W2 — 06 capture UI ∥ 09 task API",
	W2: "W3 — 07 media ∥ 11 scheduler ∥ 13 academic API",
	W3: "W4 — 08 ML ∥ 10 task UI ∥ 12 Google Calendar",
	W4: "W5 — 14 academic UI ∥ 15 search ∥ 16 insights",
	W5: "W6 — 17 host deployment",
	W6: "W7 — 22 multilingual text core (Arabic + Bahasa Melayu)",
	W7: "W8 — 23 course material (book/slides upload)",
	W8: "W9 — 24 language-aware teaching and quizzes",
	W9: "W10 — 25 study-plan import",
	W10: "W11 — 26 app-side gap closure",
	W11: "W12 — 21 hardening (app-side, AppImage)",
	W12: "W13 — 27 device parity (tablet, PWA, acceptance) — runs concurrently with 19",
	W13: "W14 — 19 Android capture (mobile, concurrent with W12/W13)",
	W14: "W15 — 20 Android widgets (mobile)",
	W15: "shipped — 18 was finished by the conductor's acceptance step",
};

// ── shell helpers ────────────────────────────────────────────────────────────
const git = (args, cwd = APP) =>
	execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const run = (cmd, args, cwd = APP) =>
	execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

const dry = process.argv.includes("--dry-run");

// ── segment file parsing ─────────────────────────────────────────────────────
function segFile(dir, id) {
	const f = path.join(dir, "docs/superpowers/progress/seg", `${SEGMENTS[id].slug}.md`);
	return fs.existsSync(f) ? f : null;
}
function parseSeg(file) {
	const text = fs.readFileSync(file, "utf8");
	const field = (k) => (text.match(new RegExp(`^${k}:[ \\t]*(.*)$`, "m")) ?? [])[1]?.trim() ?? "";
	const deviations = [];
	const re = /<!-- WAVE:DEVIATION([\s\S]*?)-->/g;
	let m;
	while ((m = re.exec(text))) {
		const body = m[1];
		const get = (k) => (body.match(new RegExp(`^${k}:[ \\t]*(.*)$`, "m")) ?? [])[1]?.trim() ?? "";
		deviations.push({ id: get("id"), decision: get("decision"), reasoning: get("reasoning"), when: get("when") });
	}
	return { status: field("status"), commits: field("commits"), gates: field("gates"), evidence: field("evidence"), deviations };
}

// ── list ─────────────────────────────────────────────────────────────────────
function list() {
	for (const [w, segs] of Object.entries(WAVES)) {
		console.log(`${w.padEnd(4)} ${segs.map((s) => `${s} ${SEGMENTS[s].slug}`).join("  ∥  ")}`);
	}
}

// ── start ────────────────────────────────────────────────────────────────────
function start(wave) {
	const segs = WAVES[wave];
	if (!segs) throw new Error(`unknown wave ${wave}`);
	const mobile = segs.filter((s) => SEGMENTS[s].repo === "mobile");
	if (mobile.length === segs.length) {
		console.log(`\n${wave} runs in the MOBILE repo — no worktrees (mobile segments are serial and\nmay run at the same time as an app wave; keep the app worktrees untouched).\n`);
		for (const s of mobile) {
			console.log(`  ${s}  cd ${MOBILE}   status file: ${path.join(PROGRESS, "seg", SEGMENTS[s].slug + ".md")}`);
		}
		console.log("\nStart one instance per segment with the working directory above, then paste its prompt.");
		return;
	}

	const dirty = git(["status", "--porcelain"])
		.split("\n")
		.filter((l) => l.trim() && !l.includes("docs/superpowers/progress/waves/"));
	if (dirty.length) {
		console.error("The main checkout is not clean. Commit or stash your own changes first:\n" + dirty.join("\n"));
		process.exit(1);
	}

	const base = git(["rev-parse", "waffle/main"]);
	const manifest = { wave, base, startedAt: new Date().toISOString(), segments: [] };
	fs.mkdirSync(WT_ROOT, { recursive: true });
	fs.mkdirSync(MANIFEST_DIR, { recursive: true });

	for (const s of segs) {
		const wt = path.join(WT_ROOT, s);
		const branch = `waffle/seg-${s}`;
		const prompt = path.join(APP, "docs/superpowers/prompts", `${SEGMENTS[s].slug}.md`);
		if (fs.existsSync(wt)) throw new Error(`worktree exists: ${wt} (run finish, or remove it)`);
		if (!fs.existsSync(prompt)) throw new Error(`missing prompt: ${prompt} — run node _build.mjs`);
		console.log(`+ worktree ${wt}  (${branch} from ${base.slice(0, 7)})`);
		if (!dry) {
			git(["worktree", "add", "-b", branch, wt, base]);
			const nm = path.join(wt, "node_modules");
			if (!fs.existsSync(nm)) {
				console.log(`  hardlinking node_modules…`);
				run("cp", ["-al", path.join(APP, "node_modules"), nm]);
			}
		}
		manifest.segments.push({ id: s, slug: SEGMENTS[s].slug, branch, worktree: wt, prompt });
	}

	const file = path.join(MANIFEST_DIR, `${wave}.json`);
	if (!dry) fs.writeFileSync(file, JSON.stringify(manifest, null, "\t") + "\n");
	console.log(`\n${wave} ready. Start ONE instance per line, each with that working directory:\n`);
	for (const seg of manifest.segments) {
		console.log(`  ${seg.id}  cd ${seg.worktree}`);
		console.log(`      paste: ${seg.prompt}`);
	}
	console.log(`\nWhen every segment file says "status: done", run:  node _wave.mjs finish ${wave}`);
}

// ── deviations + roll-up ─────────────────────────────────────────────────────
function appendDeviations(segs) {
	const waffle = path.join(APP, "docs/waffle.md");
	let text = fs.readFileSync(waffle, "utf8");
	const existing = new Set([...text.matchAll(/^\|\s*(\d+)\s*\|/gm)].map((m) => m[1]));
	let nextId = Math.max(0, ...[...existing].map(Number)) + 1;
	const rows = [];
	for (const s of segs) {
		const f = segFile(APP, s);
		if (!f) continue;
		for (const d of parseSeg(f).deviations) {
			if (!d.decision) {
				console.warn(`  ! segment ${s} has a WAVE:DEVIATION block with no decision — skipped`);
				continue;
			}
			if (!d.id || existing.has(d.id)) {
				console.warn(`  ! deviation id ${d.id || "(missing)"} taken — renumbered to #${nextId}`);
				d.id = String(nextId);
			}
			existing.add(d.id);
			nextId = Math.max(nextId, Number(d.id) + 1);
			const esc = (v) => String(v).replace(/\|/g, "\\|");
			rows.push(`| ${d.id} | **${esc(d.decision)}** | ${esc(d.reasoning)} | ${esc(d.when)} |`);
		}
	}
	if (!rows.length) return 0;
	const marker = "\n## Milestone gates";
	const at = text.indexOf(marker);
	if (at < 0) throw new Error("cannot find '## Milestone gates' in docs/waffle.md");
	text = text.slice(0, at) + rows.join("\n") + "\n" + text.slice(at);
	fs.writeFileSync(waffle, text);
	return rows.length;
}

function regenerateRollup(segs) {
	const roll = path.join(PROGRESS, "waffle-core-progress.md");
	let text = fs.readFileSync(roll, "utf8");
	const lines = ["| # | Segment | Status | Commits | Gates |", "|---|---|---|---|---|"];
	for (const id of Object.keys(SEGMENTS)) {
		const f = segFile(APP, id);
		const st = f ? parseSeg(f) : { status: "not_started", commits: "", gates: "" };
		lines.push(`| ${id} | ${SEGMENTS[id].name} | ${st.status || "not_started"} | ${st.commits || "—"} | ${st.gates || "—"} |`);
	}
	const block = `<!-- AUTO:SEGMENTS -->\n${lines.join("\n")}\n<!-- /AUTO:SEGMENTS -->`;
	const re = /<!-- AUTO:SEGMENTS -->[\s\S]*?<!-- \/AUTO:SEGMENTS -->/;
	if (!re.test(text)) throw new Error("roll-up is missing the AUTO:SEGMENTS markers");
	text = text.replace(re, block);
	fs.writeFileSync(roll, text);
}

// ── finish ───────────────────────────────────────────────────────────────────
function updateRollup(wave, g) {
	const roll = path.join(PROGRESS, "waffle-core-progress.md");
	let text = fs.readFileSync(roll, "utf8");
	const next = NEXT[wave] ?? "shipped";
	const m = next.match(/^(W\d+)/);
	const date = new Date().toISOString().slice(0, 10);
	text = text.replace(/^\*\*Last updated:\*\*.*$/m, `**Last updated:** ${date} (${wave} merged — suite ${g.pass}/${g.pass})`);
	text = text.replace(/^\*\*Current wave:\*\*.*$/m, `**Current wave:** ${m ? m[1] : "shipped"}`);
	text = text.replace(/^\*\*Next action:\*\*.*$/m,
		m ? `**Next action:** \`node docs/superpowers/prompts/_wave.mjs start ${m[1]}\` from \`app/\`` : "**Next action:** shipped");
	const marker = "\n## 4. Decision log";
	const at = text.indexOf(marker);
	if (at >= 0) {
		const head = text.slice(0, at).replace(/\n+$/, "");
		const row = `| ${date} | ${wave} | 0 | 0 | ${g.pass}/${g.pass} | merged |`;
		text = `${head}\n${row}\n${text.slice(at)}`;
	}
	fs.writeFileSync(roll, text);
}

function gates() {
	const env = { ...process.env, PATH: `${process.env.HOME}/tools/node26/bin:${process.env.PATH}`, NODE_ENV: "test" };
	const step = (label, cmd, args, timeout) => {
		try {
			const out = execFileSync(cmd, args, { cwd: APP, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout, maxBuffer: 64 * 1024 * 1024 });
			return { label, ok: true, out: (out ?? "").trim() };
		} catch (e) {
			return { label, ok: false, out: `${(e.stdout ?? "").toString()}\n${(e.stderr ?? "").toString()}`.trim() };
		}
	};
	console.log("running tsc…");
	const tsc = step("tsc", "node", ["node_modules/typescript/bin/tsc", "--noEmit"], 15 * 60_000);
	console.log(tsc.ok ? "  tsc ok" : "  tsc FAILED");
	console.log("running eslint…");
	const eslint = step("eslint", "node", ["node_modules/eslint/bin/eslint.js", "."], 15 * 60_000);
	console.log(eslint.ok ? "  eslint ok" : "  eslint FAILED");
	console.log("running the full suite (~2 min)…");
	const tests = step("tests", "node", ["node_modules/tsx/dist/cli.mjs", "--test", "tests/*.test.ts", "tests/*.test.tsx"], 30 * 60_000);
	const pass = (tests.out.match(/^ℹ pass (\d+)$/m) ?? [])[1] ?? "?";
	const fail = (tests.out.match(/^ℹ fail (\d+)$/m) ?? [])[1] ?? "?";
	console.log(tests.ok ? `  suite ${pass}/${pass}` : `  suite ${pass} pass / ${fail} fail`);
	return { ok: tsc.ok && eslint.ok && tests.ok, tsc, eslint, tests, pass, fail };
}

function finish(wave) {
	const file = path.join(MANIFEST_DIR, `${wave}.json`);
	if (!fs.existsSync(file)) throw new Error(`no manifest for ${wave}; run start ${wave} first`);
	const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
	const segs = manifest.segments.map((s) => s.id);

	const bad = [];
	for (const seg of manifest.segments) {
		const f = segFile(seg.worktree, seg.id);
		const st = f ? parseSeg(f) : { status: "missing" };
		if (st.status !== "done") bad.push(`${seg.id}: ${st.status}`);
	}
	if (bad.length) {
		console.error(`Not every segment is done:\n  ${bad.join("\n  ")}`);
		console.error("Fix or finish those segments, then re-run finish. Nothing was merged.");
		process.exit(1);
	}

	for (const seg of manifest.segments) {
		console.log(`merging ${seg.branch}…`);
		if (dry) continue;
		try {
			git(["merge", "--no-ff", "--no-edit", seg.branch]);
		} catch (e) {
			console.error(`\nCONFLICT merging ${seg.branch}. This is an ownership bug — do not hand-resolve.`);
			console.error(git(["status", "--porcelain"]));
			process.exit(1);
		}
	}

	if (!dry) {
		const added = appendDeviations(segs);
		console.log(`deviations appended to docs/waffle.md: ${added}`);
		regenerateRollup(segs);
	}

	const g = dry ? { ok: true, pass: "?", fail: "?" } : gates();
	if (!g.ok) {
		console.error("\nGATES FAILED after the merge. The merge commits stand; the tree is red.");
		console.error(g.tsc?.ok === false ? g.tsc.out.slice(-4000) : "");
		console.error(g.eslint?.ok === false ? g.eslint.out.slice(-4000) : "");
		console.error(g.tests?.ok === false ? g.tests.out.slice(-6000) : "");
		process.exit(1);
	}

	if (!dry) {
		fs.rmSync(file, { force: true });
		updateRollup(wave, g);
		git(["add", "docs/waffle.md", "docs/superpowers/progress"]);
		git(["commit", "-m", `waffle(core): ${wave} merged — deviations, roll-up, full gates ${g.pass}/${g.pass}`]);
		for (const seg of manifest.segments) {
			try {
				git(["worktree", "remove", "--force", seg.worktree]);
			} catch {
				console.warn(`  ! could not remove ${seg.worktree}`);
			}
		}
	}

	console.log(`\n${wave} merged. suite ${g.pass}/${g.pass}. Next: ${NEXT[wave] ?? "?"}`);
}

// ── main ─────────────────────────────────────────────────────────────────────
const [cmd, wave] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
try {
	if (cmd === "list") list();
	else if (cmd === "start") start(wave);
	else if (cmd === "finish") finish(wave);
	else {
		console.log("usage: node _wave.mjs list | start <Wn> | finish <Wn>   (--dry-run)");
		process.exit(1);
	}
} catch (e) {
	console.error(`\n${e.message}`);
	process.exit(1);
}
