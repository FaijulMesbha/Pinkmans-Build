import type { ViewTask } from "@/src/core";

/**
 * The create payload the drawer's Duplicate button posts: the work, not just
 * the title. Completion state and recurrence are deliberately NOT copied —
 * a duplicate is a fresh occurrence.
 */
export function duplicatePayload(task: ViewTask): Record<string, unknown> {
	return {
		title: task.title,
		notes: task.notes,
		projectId: task.projectId,
		sectionId: task.sectionId,
		priority: task.priority,
		dueAt: task.dueAt,
		dueHasTime: task.dueHasTime,
		dueTimezone: task.dueTimezone,
		deadlineAt: task.deadlineAt,
		durationMin: task.durationMin,
		labelIds: task.labelIds ?? [],
		...(task.parentId === null ? {} : { parentId: task.parentId }),
	};
}
