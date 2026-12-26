"use client";

/**
 * THE MODE BADGE (owner, 2026-11-03) — which data store this window is on.
 *
 * The desktop shell writes one query param before it loads the app:
 *   ?lh-client=1  client mode — the window shows the configured main host's app;
 *                 every read and write lands on the host, so the phone and
 *                 tablet see the same data instantly. The laptop's local
 *                 server is not running.
 *   ?lh-local=1   local fallback — the host was unreachable at launch, so
 *                 the window is on this machine's own data until the next
 *                 relaunch with the host back.
 *   absent        a plain single-machine install (the historical mode).
 *
 * The guest app (LH_GUEST_MODE=1, the second server process) renders its own
 * amber "Guest session" pill instead — the query params above never appear
 * there. One pill, bottom-left, quiet by design: it exists so the owner never
 * has to guess where a capture went.
 */

import { useEffect, useState } from "react";
import { useGuestMode } from "@/components/guest-mode";

export function ModeBadge() {
	const guest = useGuestMode();
	const [mode, setMode] = useState<"client" | "local" | null>(null);

	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		if (params.get("lh-client") === "1") setMode("client");
		else if (params.get("lh-local") === "1") setMode("local");
	}, []);

	// GUEST SESSION (2026-11-03): the second process shows its own badge —
	// the amber "Guest session" pill — instead of the host/local pair (those
	// query params only exist in the desktop shell, never on the guest app).
	if (guest) {
		return (
			<div
				data-testid="mode-badge-guest"
				title="Guest session — LearnHarness only. Your data and settings stay on the host machine."
				className="pointer-events-none fixed bottom-2 left-2 z-40 flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-background/80 px-2 py-0.5 text-[10px] text-amber-500 backdrop-blur"
			>
				<span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
				Guest session
			</div>
		);
	}

	if (mode === null) return null;

	const client = mode === "client";
	return (
		<div
			data-testid="mode-badge"
			title={
				client
					? "Main-host mode — data lives on your server, shared with the phone and tablet."
					: "Offline mode — the host was unreachable, so this window is on this machine's own data. Relaunch once the host is back to return to host mode."
			}
			className={`pointer-events-none fixed bottom-2 left-2 z-40 rounded-full border px-2 py-0.5 text-[10px] backdrop-blur ${
				client
					? "border-emerald-500/30 bg-background/80 text-muted-foreground"
					: "border-amber-500/40 bg-background/80 text-amber-500"
			}`}
		>
			{client ? "Host mode · synced" : "Offline · this machine only"}
		</div>
	);
}
