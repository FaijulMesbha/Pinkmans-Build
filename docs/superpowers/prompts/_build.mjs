#!/usr/bin/env node
/**
 * Rebuilds the paste-ready prompt files from _preamble.md + _bodies/*.md.
 *
 * The preamble is byte-identical in every prompt so a provider's prefix cache
 * hits across segments: never edit a generated prompt by hand, edit the
 * preamble or the body and re-run `node _build.mjs`.
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const preamble = readFileSync(join(here, "_preamble.md"), "utf8").trimEnd();

const bodies = readdirSync(join(here, "_bodies"))
  .filter((f) => f.endsWith(".md"))
  .sort();

if (bodies.length === 0) throw new Error("no bodies found");

for (const body of bodies) {
  const raw = readFileSync(join(here, "_bodies", body), "utf8").trimEnd();
  const num = body.slice(0, 2);
  const where = ["18", "19", "20"].includes(num)
    ? "**Work in:** `/home/waffle/learnharness-rebuild/mobile` (the mobile repo is serial — no worktree)."
    : `**Your worktree:** \`/home/waffle/learnharness-rebuild/wt/${num}\` — \`cd\` there before anything, and keep every edit under it.`;
  const text = raw.replace(/^(# SEGMENT[^\n]*\n)/m, `$1\n${where}\n`);
  const out = `${preamble}\n\n${text}\n`;
  writeFileSync(join(here, body), out);
  const words = out.split(/\s+/).length;
  console.log(`${body.padEnd(30)} ${String(words).padStart(5)} words`);
}
console.log(`\n${bodies.length} prompts written beside _preamble.md`);
