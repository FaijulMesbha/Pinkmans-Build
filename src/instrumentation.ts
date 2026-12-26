/**
 * Next.js instrumentation hook (WAFFLE M3 + WAFFLE CORE segment 11): runs
 * once when the server process boots.
 *
 * 1. The remote-device listener converges to the settings record — enabled in
 *    the record means the host comes up listening (on its private interface,
 *    token-gated) without any manual kick. NEVER in guest mode (guest-session
 *    wave): this host already has exactly one listener (the owner's), and a
 *    guest process must not bind anything.
 * 2. The scheduler's one timer starts (segment 11, brief 11.1): the boot
 *    backfill fills every NULL `reminders.next_fire_at`, then the 15 s tick
 *    fires due reminders into the notification outbox.
 * 3. The Google Calendar mirror starts (segment 12, design §9.3): the
 *    coalescing push listener, the 5-minute poll, and one catch-up sync.
 * 4. The shared-graph exporter starts (guest-session wave, owner process
 *    only): the 60 s revision-checked write of the graph view the guest
 *    process mirrors.
 *
 * Every failure is contained: remote access, reminders, the calendar
 * mirror and the exporter are not worth taking the app's boot down with.
 */
export async function register(): Promise<void> {
	if (process.env.NEXT_RUNTIME !== "nodejs") return;
	const guest = process.env.LH_GUEST_MODE === "1";
	// Both processes run this: applyRemoteAccessFromSettings is the ONE
	// guest-mode guard for the listeners AND the registry (no bind, no
	// pairing-token/ledger read-mint). Skipping it in guest mode left the
	// guest minting data-guest/remote-access.json and serving the owner-pairing
	// fields there instead of the honest guest view (found live 2026-11-07).
	try {
		const { applyRemoteAccessFromSettings } = await import("./server/remote-access.ts");
		await applyRemoteAccessFromSettings();
	} catch (err) {
		console.error("[remote-access] boot apply failed (staying local-only):", err);
	}
	if (!guest) {
		try {
			const { startSharedGraphSync } = await import("./server/shared-graph.ts");
			startSharedGraphSync();
		} catch (err) {
			console.error("[shared-graph] boot start failed (the guest mirror stays stale):", err);
		}
	}
	try {
		const { startScheduler } = await import("./server/waffle/scheduler.ts");
		startScheduler();
	} catch (err) {
		console.error("[waffle] scheduler boot failed (reminders will not fire):", err);
	}
	try {
		const { startGcal } = await import("./server/waffle/gcal/sync.ts");
		startGcal();
	} catch (err) {
		console.error("[waffle] google calendar boot failed (the mirror stays offline):", err);
	}
}
