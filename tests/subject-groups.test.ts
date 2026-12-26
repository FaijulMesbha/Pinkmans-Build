/**
 * Manual subject groups (owner, 2026-11-03) — the tier above topics.
 *
 * Pinned: CRUD over the JSON ledger (hermetic LH_DATA_DIR), name
 * uniqueness case-insensitively, source membership dedupes, delete, and
 * the merge law — manual groups WIN over folder-derived subjects.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-subject-groups-"));
process.env.LH_DATA_DIR = DATA_DIR;

const {
	listSubjectGroups,
	createSubjectGroup,
	renameSubjectGroup,
	setSubjectGroupSources,
	deleteSubjectGroup,
	mergedSourceSubjects,
} = await import("../src/server/waffle/subject-groups.ts");

after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

it("creates, lists, renames, and deletes groups in the ledger", () => {
	const group = createSubjectGroup("Bahasa Melayu", ["src_a", "src_b"]);
	assert.equal(group.name, "Bahasa Melayu");
	assert.deepEqual(group.sources, ["src_a", "src_b"]);
	assert.equal(listSubjectGroups().length, 1);

	assert.equal(renameSubjectGroup(group.id, "BM 101").name, "BM 101");
	setSubjectGroupSources(group.id, ["src_a", "src_a", "chat_1"]);
	const updated = listSubjectGroups()[0]!;
	assert.deepEqual(updated.sources, ["src_a", "chat_1"], "membership dedupes, chats allowed");

	assert.equal(deleteSubjectGroup(group.id), true);
	assert.equal(deleteSubjectGroup(group.id), false);
	assert.deepEqual(listSubjectGroups(), []);
});

it("refuses empty and duplicate names", () => {
	createSubjectGroup("Linguistics");
	assert.throws(() => createSubjectGroup(""), /must not be empty/);
	assert.throws(() => createSubjectGroup("LINGUISTICS"), /already exists/);
	const [group] = listSubjectGroups();
	assert.throws(() => renameSubjectGroup("sg_missing", "x"), /no such subject/);
	assert.throws(() => setSubjectGroupSources("sg_missing", []), /no such subject/);
	assert.ok(group);
});

it("the merge law: manual groups win over folder-derived subjects", () => {
	const folder = { src_bm: "Bahasa Melayu", src_lin: "Linguistics" };
	const groups = [
		{ id: "sg_1", name: "Sem 5 · Language", sources: ["src_bm", "chat_9"], createdAt: "" },
	];
	const merged = mergedSourceSubjects(folder, groups);
	assert.equal(merged.src_bm, "Sem 5 · Language", "manual overrides the folder subject");
	assert.equal(merged.src_lin, "Linguistics", "untouched sources keep theirs");
	assert.equal(merged.chat_9, "Sem 5 · Language", "chat ids join the map");
	assert.deepEqual(mergedSourceSubjects(folder, []), folder, "no groups → folder map verbatim");
});
