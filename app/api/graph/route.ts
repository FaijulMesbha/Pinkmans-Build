import { graphView } from "@/src/server";
import { isGuestMode, readSharedGraph } from "@/src/server";

/**
 * The home graph view's data endpoint (W4; vision §1 "Home page") — thin
 * transport: the server entry (src/server/graph.ts) returns nodes, edges,
 * session provenance, and per-session understanding observations.
 *
 * THE SHARED SOURCE (guest-session wave): in guest mode, `?source=shared`
 * serves the OWNER's exported graph view (LH_SHARED_GRAPH_FILE, written by
 * the owner process's shared-graph.ts) with readOnly:true — the guest may
 * look at the owner's graph but every write path in this process targets
 * the GUEST's own data dir, so there is nothing to guard server-side; the
 * flag is the UI's contract to hide the edit affordances. Everywhere else
 * (own graph, owner process) the parameter is simply ignored.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	if (isGuestMode() && new URL(request.url).searchParams.get("source") === "shared") {
		const shared = readSharedGraph();
		if (!shared) {
			return Response.json({ error: "shared graph is not available" }, { status: 404 });
		}
		return Response.json({ ...shared.snapshot, readOnly: true, sharedRevision: shared.revision });
	}
	return Response.json(graphView());
}
