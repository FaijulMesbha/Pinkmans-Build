import { redirect } from "next/navigation";
import { isGuestMode } from "@/src/server";
import { ProjectSurface } from "@/components/waffle/project-page";

// ONE PROJECT (owner, 2026-11-03): the sidebar's project rows finally have a
// destination — rename, archive, add a task, and browse this project's open
// tasks. A thin server shell; the surface fetches on mount and refetches on
// `waffle-changed` like every other Waffle page.
export const dynamic = "force-dynamic";

export default async function ProjectPageRoute({
	params,
}: {
	params: Promise<{ id: string }>;
}) {
	// GUEST SESSION: Waffle is owner data — the guest lands on /graph.
	if (isGuestMode()) redirect("/graph");
	const { id } = await params;
	return <ProjectSurface projectId={id} />;
}
