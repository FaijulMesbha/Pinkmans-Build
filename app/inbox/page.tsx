import { redirect } from "next/navigation";
import { isGuestMode } from "@/src/server";
import { InboxSurface } from "@/components/waffle/inbox-list";

// THE INBOX (segment 06, design §12.1): one chronological stream of
// everything captured. The page is a thin server shell; the surface fetches
// the log on mount and refetches on `waffle-changed` (notify-then-fetch).
export default function InboxPage() {
	// GUEST SESSION: Waffle is owner data — the guest lands on /graph.
	if (isGuestMode()) redirect("/graph");
	return <InboxSurface />;
}
