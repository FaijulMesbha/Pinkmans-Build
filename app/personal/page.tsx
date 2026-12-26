import { redirect } from "next/navigation";
import { isGuestMode } from "@/src/server";
import { PersonalSurface } from "@/components/waffle/personal-view";

// PERSONAL (2026-11-05): the owner's quiet tracker — how long since the last
// check-in, and how often the periodic things come around. It is owner-only
// data: the guest process never sees it, and a guest who opens the URL lands
// on /graph like every other Waffle page. The shell is the same as Today's:
// route, dynamism, and the guest guard, nothing else.
export const dynamic = "force-dynamic";

export default function PersonalPage() {
	// GUEST SESSION: Waffle is owner data — the guest lands on /graph.
	if (isGuestMode()) redirect("/graph");
	return <PersonalSurface />;
}
