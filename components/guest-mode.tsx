"use client";

/**
 * GUEST MODE context (guest-session wave, 2026-11-03). The server process
 * knows it is the guest app (LH_GUEST_MODE=1); the root layout — a server
 * component — reads the flag and passes it down through this provider, so
 * every client surface (sidebar nav, settings dialog, graph view, mode
 * badge) can prune to the LearnHarness-only guest experience without a
 * fetch, a query param, or an env leak to the browser.
 */

import { createContext, useContext, type ReactNode } from "react";

const GuestModeContext = createContext(false);

export function GuestModeProvider({ value, children }: { value: boolean; children: ReactNode }) {
	return <GuestModeContext.Provider value={value}>{children}</GuestModeContext.Provider>;
}

export function useGuestMode(): boolean {
	return useContext(GuestModeContext);
}
