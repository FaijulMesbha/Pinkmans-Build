/**
 * MANUAL SUBJECT GROUPS (owner, 2026-11-03) — the tier above topics.
 *
 * A group is a name + a set of source ids (chat ids and notes `src_` ids
 * alike). `graphView` merges these with the folder-derived subjects into
 * one source → subject map (a manual assignment WINS over the folder);
 * the graph's Subjects toggles, the chain table's subject grouping, and
 * the "By subject (columns)" depth anchor all read that one map, so a
 * manual grouping reorganizes the whole system, not just one menu.
 *
 * Ledger: `data/graph/subject-groups.json` — a small JSON list,
 * read-modify-write like pins.json (rebuildable, unversioned).
 */

import * as fs from "node:fs";
import { SUBJECT_GROUPS_FILE } from "../../../config.ts";
import { newId } from "../../core/waffle/ids.ts";

export interface SubjectGroup {
	/** "sg_" + id — stable across renames. */
	id: string;
	name: string;
	/** Source ids (chat ids and notes src_ ids) in this subject. */
	sources: string[];
	createdAt: string;
}

interface SubjectGroupsFile {
	version: 1;
	groups: SubjectGroup[];
}

function read(): SubjectGroupsFile {
	try {
		const parsed: unknown = JSON.parse(fs.readFileSync(SUBJECT_GROUPS_FILE, "utf8"));
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			Array.isArray((parsed as SubjectGroupsFile).groups)
		) {
			return parsed as SubjectGroupsFile;
		}
	} catch {
		/* first read — empty below */
	}
	return { version: 1, groups: [] };
}

function write(file: SubjectGroupsFile): void {
	fs.mkdirSync(SUBJECT_GROUPS_FILE.slice(0, SUBJECT_GROUPS_FILE.lastIndexOf("/")), { recursive: true });
	const tmp = `${SUBJECT_GROUPS_FILE}.tmp-${process.pid}`;
	fs.writeFileSync(tmp, JSON.stringify(file, null, "\t"), "utf8");
	fs.renameSync(tmp, SUBJECT_GROUPS_FILE);
}

export function listSubjectGroups(): SubjectGroup[] {
	return read().groups.map((group) => ({ ...group, sources: [...group.sources] }));
}

export function createSubjectGroup(name: string, sources: string[] = []): SubjectGroup {
	const clean = name.trim();
	if (clean === "") throw new Error("subject name must not be empty");
	const file = read();
	if (file.groups.some((group) => group.name.toLowerCase() === clean.toLowerCase())) {
		throw new Error(`a subject named "${clean}" already exists`);
	}
	const group: SubjectGroup = {
		id: `sg_${newId(Date.now())}`,
		name: clean.slice(0, 60),
		sources: [...new Set(sources)],
		createdAt: new Date().toISOString(),
	};
	file.groups.push(group);
	write(file);
	return group;
}

export function renameSubjectGroup(id: string, name: string): SubjectGroup {
	const clean = name.trim();
	if (clean === "") throw new Error("subject name must not be empty");
	const file = read();
	const group = file.groups.find((candidate) => candidate.id === id);
	if (group === undefined) throw new Error("no such subject group");
	if (file.groups.some((other) => other.id !== id && other.name.toLowerCase() === clean.toLowerCase())) {
		throw new Error(`a subject named "${clean}" already exists`);
	}
	group.name = clean.slice(0, 60);
	write(file);
	return { ...group };
}

export function setSubjectGroupSources(id: string, sources: string[]): SubjectGroup {
	const file = read();
	const group = file.groups.find((candidate) => candidate.id === id);
	if (group === undefined) throw new Error("no such subject group");
	group.sources = [...new Set(sources.filter((source) => typeof source === "string" && source !== ""))];
	write(file);
	return { ...group, sources: [...group.sources] };
}

export function deleteSubjectGroup(id: string): boolean {
	const file = read();
	const before = file.groups.length;
	file.groups = file.groups.filter((group) => group.id !== id);
	if (file.groups.length === before) return false;
	write(file);
	return true;
}

/**
 * The merge the whole system reads: source id → subject, with manual
 * groups layered OVER the folder-derived map. Pure (map in), so tests
 * pin it without touching the ledger.
 */
export function mergedSourceSubjects(
	folderSubjects: Readonly<Record<string, string>>,
	groups: ReadonlyArray<SubjectGroup> = listSubjectGroups(),
): Record<string, string> {
	const merged: Record<string, string> = { ...folderSubjects };
	for (const group of groups) {
		for (const source of group.sources) merged[source] = group.name;
	}
	return merged;
}
