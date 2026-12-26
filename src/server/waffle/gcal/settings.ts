/**
 * Google Calendar settings that belong to the CONNECTION rather than the
 * calendar itself (segment 12.5): the "mirror reminders" toggle and the
 * owner's Gmail address (the calendar ACL target).
 *
 * The `waffle` settings section is owned by segment 02 and its write verb
 * (`PUT /api/settings/waffle`) is not registered, so the calendar's own
 * route writes these two keys through the settings store here. The record
 * stays a delta: everything else in it rides through untouched.
 */

import { resolveWaffle } from "../../../core/settings.ts";
import { readSettings, writeSettings } from "../../../store/settings.ts";

export interface GcalSettingsPatch {
	mirrorRemindersToGcal?: boolean;
	ownerEmail?: string | null;
}

export interface GcalSettingsSummary {
	mirrorRemindersToGcal: boolean;
	ownerEmail: string | null;
}

export function gcalSettings(): GcalSettingsSummary {
	const waffle = resolveWaffle(readSettings());
	return {
		mirrorRemindersToGcal: waffle.mirrorRemindersToGcal,
		ownerEmail: waffle.gcalOwnerEmail,
	};
}

/** Merge the two calendar-owned keys into the settings record. */
export function updateGcalSettings(patch: GcalSettingsPatch): GcalSettingsSummary {
	const record = readSettings();
	const waffle = { ...(record?.waffle ?? {}) };
	if (patch.mirrorRemindersToGcal !== undefined) {
		waffle.mirrorRemindersToGcal = patch.mirrorRemindersToGcal;
	}
	if (patch.ownerEmail !== undefined) waffle.gcalOwnerEmail = patch.ownerEmail;
	writeSettings({ ...(record ?? {}), waffle });
	return gcalSettings();
}
