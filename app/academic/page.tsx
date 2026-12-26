import { redirect } from "next/navigation";
import { isGuestMode } from "@/src/server";
import { AcademicSurface } from "@/components/waffle/academic/course-list";

// ACADEMIC (segment 14, design §12.1): the term selector and the courses.
// The page is a thin server shell; the surface fetches the term's courses on
// mount and refetches on `waffle-changed` (notify-then-fetch).
export const dynamic = "force-dynamic";

export default function AcademicPage() {
	// GUEST SESSION: Waffle is owner data — the guest lands on /graph.
	if (isGuestMode()) redirect("/graph");
	return <AcademicSurface />;
}
