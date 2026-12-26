/**
 * PATCH /api/waffle/materials/course-language — set a course's target
 * language (`ar` | `ms` | `en` | null).
 *
 * WHY IT LIVES UNDER `materials/` (segment 23 deviation): the selector sits
 * on the course header and writes `courses.language` through the academic
 * store's `updateCourse`, but OWNERSHIP.md grants this segment only
 * `src/server/waffle/academic.ts` — not the academic course PATCH route's
 * body parser (`app/api/waffle/academic/_shared.ts`). A materials-owned
 * endpoint keeps every edit inside segment 23's paths; the store call, the
 * validation and the `waffle-changed` emission are the academic ones.
 *
 * The value is the language a NEW material inherits; changing it never
 * rewrites an existing material's language.
 */
import type { MaterialLanguage } from "@/src/core";
import { WaffleValidationError, updateCourse } from "@/src/server";
import { failure, jsonBody } from "../_shared.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LANGUAGES = new Set(["ar", "ms", "en"]);

export async function PATCH(req: Request): Promise<Response> {
	try {
		const body = await jsonBody(req);
		const courseId = body["courseId"];
		if (typeof courseId !== "string" || courseId.trim() === "") {
			throw new WaffleValidationError("courseId must be a non-empty string");
		}
		const raw = body["language"];
		if (raw !== null && typeof raw !== "string") {
			throw new WaffleValidationError("language must be ar, ms, en or null");
		}
		if (typeof raw === "string" && !LANGUAGES.has(raw)) {
			throw new WaffleValidationError("language must be ar, ms, en or null");
		}
		const language = (raw ?? null) as MaterialLanguage | null;
		return Response.json(updateCourse(courseId, { language }));
	} catch (error) {
		return failure("PATCH /api/waffle/materials/course-language", error);
	}
}
