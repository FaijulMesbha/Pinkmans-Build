import { redirect } from "next/navigation";
import { isGuestMode } from "@/src/server";
import { CourseSurface } from "@/components/waffle/academic/course-page";

// ONE COURSE (segment 14, design §8.6, §12.3): the header and the five
// tabs. The page awaits the dynamic segment (Next 16 params are a promise)
// and hands the id to the connected surface.
export const dynamic = "force-dynamic";

export default async function CoursePageRoute({
	params,
}: {
	params: Promise<{ courseId: string }>;
}) {
	// GUEST SESSION: Waffle is owner data — the guest lands on /graph.
	if (isGuestMode()) redirect("/graph");
	const { courseId } = await params;
	return <CourseSurface courseId={courseId} />;
}
