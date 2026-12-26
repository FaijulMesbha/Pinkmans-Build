/**
 * /api/graph/subject-groups — the manual subject tier (owner, 2026-11-03).
 *
 *   GET                 → { groups: [{id, name, sources}] }
 *   POST {name}         → 201 the created group
 *   PATCH {id, name?, sources?} → the updated group
 *   DELETE ?id=         → {ok}
 *
 * Regular /api (device-gated like every other route): groups are app DATA
 * — they exist on the host and sync to every client by virtue of living
 * there. Renames and membership changes reach the graph/chain surfaces on
 * the next /api/graph fetch (notify-then-fetch is not wired for this
 * ledger; the surfaces refetch on the snapshot event they already follow).
 */
import {
	createSubjectGroup,
	deleteSubjectGroup,
	listSubjectGroups,
	renameSubjectGroup,
	setSubjectGroupSources,
} from "@/src/server";

export const dynamic = "force-dynamic";

const idOf = (body: Record<string, unknown>): string | null =>
	typeof body.id === "string" && body.id !== "" ? body.id : null;

const sourcesOf = (body: Record<string, unknown>): string[] | null => {
	if (!Array.isArray(body.sources) || body.sources.some((source) => typeof source !== "string")) return null;
	return body.sources as string[];
};

export async function GET() {
	return Response.json({ groups: listSubjectGroups() }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "invalid JSON body" }, { status: 400 });
	}
	if (typeof body !== "object" || body === null) {
		return Response.json({ error: "invalid JSON body" }, { status: 400 });
	}
	const { name, sources } = body as Record<string, unknown>;
	if (typeof name !== "string" || name.trim() === "") {
		return Response.json({ error: "name must be a non-empty string" }, { status: 400 });
	}
	const memberList = sources === undefined ? [] : sourcesOf({ sources });
	if (sources !== undefined && memberList === null) {
		return Response.json({ error: "sources must be a list of ids" }, { status: 400 });
	}
	try {
		return Response.json(createSubjectGroup(name, memberList ?? []), { status: 201 });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "create failed" },
			{ status: 400 },
		);
	}
}

export async function PATCH(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "invalid JSON body" }, { status: 400 });
	}
	if (typeof body !== "object" || body === null) {
		return Response.json({ error: "invalid JSON body" }, { status: 400 });
	}
	const record = body as Record<string, unknown>;
	const id = idOf(record);
	if (id === null) return Response.json({ error: "id is required" }, { status: 400 });
	try {
		let group;
		if (Object.hasOwn(record, "name")) {
			if (typeof record.name !== "string") {
				return Response.json({ error: "name must be a string" }, { status: 400 });
			}
			group = renameSubjectGroup(id, record.name);
		}
		if (Object.hasOwn(record, "sources")) {
			const memberList = sourcesOf(record);
			if (memberList === null) {
				return Response.json({ error: "sources must be a list of ids" }, { status: 400 });
			}
			group = setSubjectGroupSources(id, memberList);
		}
		if (group === undefined) return Response.json({ error: "nothing to update" }, { status: 400 });
		return Response.json(group);
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "update failed" },
			{ status: 400 },
		);
	}
}

export async function DELETE(request: Request) {
	const id = new URL(request.url).searchParams.get("id");
	if (id === null || id === "") {
		return Response.json({ error: "id is required" }, { status: 400 });
	}
	return Response.json({ ok: deleteSubjectGroup(id) });
}
