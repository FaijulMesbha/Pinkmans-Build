import { redirect } from "next/navigation";
import { isGuestMode } from "@/src/server";
import { TodaySurface } from "@/components/waffle/today-view";

// TODAY (segment 06, design §12.1): `/` used to host the graph; it now hosts
// the day. `/graph` is the old graph home. Segment 10 replaced the
// placeholder with the real view (`components/waffle/today-view.tsx`); the
// route, its dynamism and the shell around it stay exactly this.
export const dynamic = "force-dynamic";

export default function TodayPage() {
	// GUEST SESSION: Waffle is owner data — the guest lands on /graph.
	if (isGuestMode()) redirect("/graph");
	return <TodaySurface />;
}
