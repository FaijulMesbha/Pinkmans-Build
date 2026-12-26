/**
 * Shared HTTP plumbing for the academic routes (segment 13, task 13.4).
 * Colocated under `academic/` beside the handlers; Next never routes a
 * non-`route.ts` file.
 *
 * THIN BY LAW: these helpers only parse a request body and map store errors
 * to statuses. Validation semantics, transactions and events live in
 * `src/server/waffle/academic.ts` — a route composes ONE store call.
 *
 * The base readers/error map are segment 09's (`tasks/_shared.ts`); the
 * builders below add the academic field shapes so twelve handlers do not
 * each re-type the same field list.
 */

import {
	WaffleValidationError,
	type AssessmentPatch,
	type BlockPatch,
	type CoursePatch,
	type CreateAssessmentInput,
	type CreateBlockInput,
	type CreateCourseInput,
	type CreateLectureInput,
	type CreateReadingInput,
	type CreateTermInput,
	type LecturePatch,
	type ReadingPatch,
	type TermPatch,
} from "@/src/server";
import {
	readNullableString,
	readNumberOrNull,
	readString,
} from "../tasks/_shared.ts";

export {
	badRequest,
	deviceIdOf,
	failure,
	jsonBody,
	queryBool,
	queryInt,
	queryString,
	readBoolean,
	readNullableString,
	readNumberOrNull,
	readString,
	readStringArray,
	requireIdempotencyKey,
} from "../tasks/_shared.ts";

/** A body field that must be a non-empty string (the store trims it again). */
export function requiredString(body: Record<string, unknown>, key: string): string {
	const value = body[key];
	if (typeof value !== "string" || value.trim() === "") {
		throw new WaffleValidationError(`${key} must be a non-empty string`);
	}
	return value;
}

/** A body field that must be a number (the store validates the range). */
export function requiredNumber(body: Record<string, unknown>, key: string): number {
	const value = body[key];
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new WaffleValidationError(`${key} must be a number`);
	}
	return value;
}

// ---------------------------------------------------------------------------
// Body → store input (types are the store's; unknown keys are ignored)
// ---------------------------------------------------------------------------

export function termInputFrom(body: Record<string, unknown>): CreateTermInput {
	return {
		name: requiredString(body, "name"),
		startDate: readNullableString(body, "startDate"),
		endDate: readNullableString(body, "endDate"),
		kind: readNullableString(body, "kind"),
	};
}

export function termPatchFrom(body: Record<string, unknown>): TermPatch {
	const patch: TermPatch = {};
	const name = readString(body, "name");
	if (name !== undefined) patch.name = name;
	const startDate = readNullableString(body, "startDate");
	if (startDate !== undefined) patch.startDate = startDate;
	const endDate = readNullableString(body, "endDate");
	if (endDate !== undefined) patch.endDate = endDate;
	const kind = readNullableString(body, "kind");
	if (kind !== undefined) patch.kind = kind;
	return patch;
}

export function courseInputFrom(body: Record<string, unknown>): CreateCourseInput {
	return {
		termId: requiredString(body, "termId"),
		code: requiredString(body, "code"),
		title: requiredString(body, "title"),
		instructor: readNullableString(body, "instructor"),
		credits: readNumberOrNull(body, "credits"),
		color: readNullableString(body, "color"),
		notes: readNullableString(body, "notes"),
	};
}

export function coursePatchFrom(body: Record<string, unknown>): CoursePatch {
	const patch: CoursePatch = {};
	const termId = readString(body, "termId");
	if (termId !== undefined) patch.termId = termId;
	const code = readString(body, "code");
	if (code !== undefined) patch.code = code;
	const title = readString(body, "title");
	if (title !== undefined) patch.title = title;
	const instructor = readNullableString(body, "instructor");
	if (instructor !== undefined) patch.instructor = instructor;
	const credits = readNumberOrNull(body, "credits");
	if (credits !== undefined) patch.credits = credits;
	const color = readNullableString(body, "color");
	if (color !== undefined) patch.color = color;
	const notes = readNullableString(body, "notes");
	if (notes !== undefined) patch.notes = notes;
	return patch;
}

export function blockInputFrom(body: Record<string, unknown>): CreateBlockInput {
	return {
		courseId: requiredString(body, "courseId"),
		weekday: requiredNumber(body, "weekday"),
		startMin: requiredNumber(body, "startMin"),
		endMin: requiredNumber(body, "endMin"),
		room: readNullableString(body, "room"),
		kind: readNullableString(body, "kind"),
		validFrom: readNullableString(body, "validFrom"),
		validTo: readNullableString(body, "validTo"),
		gcalEventId: readNullableString(body, "gcalEventId"),
	};
}

export function blockPatchFrom(body: Record<string, unknown>): BlockPatch {
	const patch: BlockPatch = {};
	const weekday = readNumberOrNull(body, "weekday");
	if (weekday !== undefined && weekday !== null) patch.weekday = weekday;
	const startMin = readNumberOrNull(body, "startMin");
	if (startMin !== undefined && startMin !== null) patch.startMin = startMin;
	const endMin = readNumberOrNull(body, "endMin");
	if (endMin !== undefined && endMin !== null) patch.endMin = endMin;
	const room = readNullableString(body, "room");
	if (room !== undefined) patch.room = room;
	const kind = readNullableString(body, "kind");
	if (kind !== undefined) patch.kind = kind;
	const validFrom = readNullableString(body, "validFrom");
	if (validFrom !== undefined) patch.validFrom = validFrom;
	const validTo = readNullableString(body, "validTo");
	if (validTo !== undefined) patch.validTo = validTo;
	const gcalEventId = readNullableString(body, "gcalEventId");
	if (gcalEventId !== undefined) patch.gcalEventId = gcalEventId;
	return patch;
}

export function assessmentInputFrom(body: Record<string, unknown>): CreateAssessmentInput {
	return {
		courseId: requiredString(body, "courseId"),
		title: requiredString(body, "title"),
		kind: requiredString(body, "kind"),
		dueAt: readNullableString(body, "dueAt"),
		deadlineAt: readNullableString(body, "deadlineAt"),
		weightPct: readNumberOrNull(body, "weightPct"),
		maxScore: readNumberOrNull(body, "maxScore"),
		score: readNumberOrNull(body, "score"),
		status: readString(body, "status"),
		notes: readNullableString(body, "notes"),
	};
}

export function assessmentPatchFrom(body: Record<string, unknown>): AssessmentPatch {
	const patch: AssessmentPatch = {};
	const title = readString(body, "title");
	if (title !== undefined) patch.title = title;
	const kind = readString(body, "kind");
	if (kind !== undefined) patch.kind = kind;
	const dueAt = readNullableString(body, "dueAt");
	if (dueAt !== undefined) patch.dueAt = dueAt;
	const deadlineAt = readNullableString(body, "deadlineAt");
	if (deadlineAt !== undefined) patch.deadlineAt = deadlineAt;
	const weightPct = readNumberOrNull(body, "weightPct");
	if (weightPct !== undefined) patch.weightPct = weightPct;
	const maxScore = readNumberOrNull(body, "maxScore");
	if (maxScore !== undefined) patch.maxScore = maxScore;
	const score = readNumberOrNull(body, "score");
	if (score !== undefined) patch.score = score;
	const status = readString(body, "status");
	if (status !== undefined) patch.status = status;
	const notes = readNullableString(body, "notes");
	if (notes !== undefined) patch.notes = notes;
	return patch;
}

export function readingInputFrom(body: Record<string, unknown>): CreateReadingInput {
	return {
		courseId: requiredString(body, "courseId"),
		title: requiredString(body, "title"),
		source: readNullableString(body, "source"),
		pages: readNullableString(body, "pages"),
		dueAt: readNullableString(body, "dueAt"),
		status: readString(body, "status"),
		entryId: readNullableString(body, "entryId"),
	};
}

export function readingPatchFrom(body: Record<string, unknown>): ReadingPatch {
	const patch: ReadingPatch = {};
	const title = readString(body, "title");
	if (title !== undefined) patch.title = title;
	const source = readNullableString(body, "source");
	if (source !== undefined) patch.source = source;
	const pages = readNullableString(body, "pages");
	if (pages !== undefined) patch.pages = pages;
	const dueAt = readNullableString(body, "dueAt");
	if (dueAt !== undefined) patch.dueAt = dueAt;
	const status = readString(body, "status");
	if (status !== undefined) patch.status = status;
	const entryId = readNullableString(body, "entryId");
	if (entryId !== undefined) patch.entryId = entryId;
	return patch;
}

export function lectureInputFrom(body: Record<string, unknown>): CreateLectureInput {
	return {
		courseId: requiredString(body, "courseId"),
		onDate: requiredString(body, "onDate"),
		topic: readNullableString(body, "topic"),
		sessionId: readNullableString(body, "sessionId"),
		sourceId: readNullableString(body, "sourceId"),
		entryId: readNullableString(body, "entryId"),
	};
}

export function lecturePatchFrom(body: Record<string, unknown>): LecturePatch {
	const patch: LecturePatch = {};
	const onDate = readString(body, "onDate");
	if (onDate !== undefined) patch.onDate = onDate;
	const topic = readNullableString(body, "topic");
	if (topic !== undefined) patch.topic = topic;
	const sessionId = readNullableString(body, "sessionId");
	if (sessionId !== undefined) patch.sessionId = sessionId;
	const sourceId = readNullableString(body, "sourceId");
	if (sourceId !== undefined) patch.sourceId = sourceId;
	const entryId = readNullableString(body, "entryId");
	if (entryId !== undefined) patch.entryId = entryId;
	return patch;
}
