"use client";

/**
 * Settings → Calendar (segment 12.5, design §9).
 *
 * The Google mirror's one surface: connect with a service-account key file
 * (the server reads the path; the key never enters the browser), the
 * connected state + calendar name, the "mirror reminders" toggle, the last
 * sync time, and disconnect. One quiet line states the Phase C rule: after
 * the phone app owns reminders, the calendar is purely visual.
 *
 * Dark only, existing tokens/components, no focus decoration of its own —
 * the settings kit renders every control.
 */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsRow, Toggle } from "./controls.tsx";

interface CalendarStatus {
	status: "disconnected" | "connected" | "error";
	calendarId: string | null;
	error: string | null;
	lastPollAt: string | null;
	calendarName: string | null;
	mirrorReminders: boolean;
	ownerEmail: string | null;
}

const STATUS_URL = "/api/waffle/calendar/status";
const CONNECT_URL = "/api/waffle/calendar/connect";
const SETTINGS_URL = "/api/waffle/calendar/settings";

const PHASE_C_NOTE = "After Phase C the phone app owns reminders; this calendar is a visual mirror.";
const NOT_CONNECTED_COPY =
	"Connect a Google service account to mirror tasks into a Waffle calendar. The app works fully without it.";
const LOAD_ERROR = "Couldn’t read the calendar connection.";
const CONNECT_ERROR = "Couldn’t connect Google Calendar.";
const DISCONNECT_ERROR = "Couldn’t disconnect Google Calendar.";
const TOGGLE_ERROR = "Couldn’t change reminder mirroring.";

export function lastSyncText(iso: string | null): string {
	if (iso === null) return "Never synced";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "Never synced";
	return `Last sync ${date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
}

function isStatus(value: unknown): value is CalendarStatus {
	if (value === null || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return (
		(record.status === "disconnected" || record.status === "connected" || record.status === "error") &&
		(record.calendarId === null || typeof record.calendarId === "string") &&
		(record.error === null || typeof record.error === "string") &&
		(record.lastPollAt === null || typeof record.lastPollAt === "string") &&
		(record.calendarName === null || typeof record.calendarName === "string") &&
		typeof record.mirrorReminders === "boolean" &&
		(record.ownerEmail === null || typeof record.ownerEmail === "string")
	);
}

function replyError(value: unknown, fallback: string): string {
	const record = value as Record<string, unknown> | null;
	return record !== null && typeof record === "object" && typeof record.error === "string"
		? record.error
		: fallback;
}

export function CalendarSection() {
	const [status, setStatus] = useState<CalendarStatus | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [keyPath, setKeyPath] = useState("");
	const [ownerEmail, setOwnerEmail] = useState("");

	const load = useCallback(async (): Promise<CalendarStatus | null> => {
		try {
			const response = await fetch(STATUS_URL, { cache: "no-store" });
			const body: unknown = await response.json();
			if (!isStatus(body)) {
				setError(LOAD_ERROR);
				return null;
			}
			setStatus(body);
			setOwnerEmail((current) => (current === "" ? body.ownerEmail ?? "" : current));
			return body;
		} catch {
			setError(LOAD_ERROR);
			return null;
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	async function connect(): Promise<void> {
		setBusy(true);
		setError(null);
		try {
			const response = await fetch(CONNECT_URL, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					keyPath: keyPath.trim(),
					...(ownerEmail.trim() === "" ? {} : { ownerEmail: ownerEmail.trim() }),
				}),
			});
			const body: unknown = await response.json();
			if (!response.ok) {
				setError(replyError(body, CONNECT_ERROR));
				return;
			}
			const refreshed = await load();
			if (refreshed?.status === "error") setError(refreshed.error ?? CONNECT_ERROR);
		} catch {
			setError(CONNECT_ERROR);
		} finally {
			setBusy(false);
		}
	}

	async function disconnect(): Promise<void> {
		setBusy(true);
		setError(null);
		try {
			const response = await fetch(CONNECT_URL, { method: "DELETE" });
			if (!response.ok) {
				const body: unknown = await response.json().catch(() => null);
				setError(replyError(body, DISCONNECT_ERROR));
				return;
			}
			await load();
		} catch {
			setError(DISCONNECT_ERROR);
		} finally {
			setBusy(false);
		}
	}

	async function setMirror(next: boolean): Promise<void> {
		if (status === null) return;
		setStatus({ ...status, mirrorReminders: next });
		setError(null);
		try {
			const response = await fetch(SETTINGS_URL, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mirrorRemindersToGcal: next }),
			});
			if (!response.ok) {
				setStatus({ ...status, mirrorReminders: !next });
				setError(TOGGLE_ERROR);
			}
		} catch {
			setStatus({ ...status, mirrorReminders: !next });
			setError(TOGGLE_ERROR);
		}
	}

	if (status === null) {
		return (
			<p className="text-xs text-muted-foreground/70" data-testid="calendar-section-loading">
				{error ?? "Checking the calendar connection…"}
			</p>
		);
	}

	if (status.status !== "connected") {
		return (
			<div className="flex flex-col gap-4" data-testid="calendar-section">
				<p className="text-xs text-muted-foreground">
					{status.status === "error" && status.error ? status.error : NOT_CONNECTED_COPY}
				</p>
				<label className="flex flex-col gap-1.5">
					<span className="text-xs uppercase tracking-widest text-muted-foreground">
						Service account key file
					</span>
					<Input
						value={keyPath}
						onChange={(event) => setKeyPath(event.target.value)}
						placeholder="/path/to/service-account.json"
						spellCheck={false}
						autoComplete="off"
						aria-label="Service account key file"
					/>
				</label>
				<label className="flex flex-col gap-1.5">
					<span className="text-xs uppercase tracking-widest text-muted-foreground">
						Google account (Gmail)
					</span>
					<Input
						value={ownerEmail}
						onChange={(event) => setOwnerEmail(event.target.value)}
						placeholder="you@gmail.com"
						spellCheck={false}
						autoComplete="off"
						aria-label="Google account (Gmail)"
					/>
				</label>
				<div className="flex items-center gap-3">
					<Button size="sm" onClick={() => void connect()} disabled={busy || keyPath.trim() === ""}>
						{busy ? "Connecting…" : "Connect"}
					</Button>
					{error !== null && <span className="text-xs text-muted-foreground">{error}</span>}
				</div>
				<p className="text-xs text-muted-foreground/70">{PHASE_C_NOTE}</p>
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-4" data-testid="calendar-section">
			<SettingsRow label={status.calendarName ?? "Waffle"} hint={status.calendarId ?? undefined}>
				<span className="text-xs text-muted-foreground">{lastSyncText(status.lastPollAt)}</span>
			</SettingsRow>
			<SettingsRow label="Mirror reminders" hint="Copy relative reminders onto calendar events.">
				<Toggle
					checked={status.mirrorReminders}
					onChange={(next) => void setMirror(next)}
					label="Mirror reminders"
				/>
			</SettingsRow>
			<div className="flex items-center justify-between gap-3">
				<Button variant="ghost" size="sm" onClick={() => void disconnect()} disabled={busy}>
					{busy ? "Disconnecting…" : "Disconnect"}
				</Button>
				{error !== null && <span className="text-xs text-muted-foreground">{error}</span>}
			</div>
			<p className="text-xs text-muted-foreground/70">{PHASE_C_NOTE}</p>
			{status.error !== null && <p className="text-xs text-muted-foreground">{status.error}</p>}
		</div>
	);
}
