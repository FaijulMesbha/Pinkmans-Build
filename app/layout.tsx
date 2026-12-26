import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ExtractionLogPanel } from "@/components/extraction-log-panel";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import { ModeBadge } from "@/components/mode-badge";
import { GuestModeProvider } from "@/components/guest-mode";
import { isGuestMode } from "@/src/server";

// Chrome = JetBrains Mono, teaching prose = Source Sans 3, titles = CMU
// Serif (the bundled lh-cmu @font-face in globals.css — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });

// Segment 27.2 — the tablet's "app". The manifest (public/manifest.webmanifest)
// and this viewport export are all the install story needs.
//
// THERE IS NO SERVICE WORKER, AND THERE MUST NOT BE ONE: the host is the
// truth and a cached API is a lie (design §5.1). The offline path is the
// client outbox (lib/outbox.ts) — captures queue locally and drain when
// the host returns — not a cache. Do not "fix" this by adding a service
// worker, Workbox, or next-pwa.
export const viewport: Viewport = {
	width: "device-width",
	initialScale: 1,
	// The capture sheet and the drawers read the visual viewport (dvh), and
	// the standalone app's bottom edge clears the home indicator only when
	// the viewport extends under it.
	viewportFit: "cover",
	themeColor: "#000000",
};

export const metadata: Metadata = {
	title: "LearnHarness Waffle",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
	manifest: "/manifest.webmanifest",
	appleWebApp: {
		capable: true,
		statusBarStyle: "black-translucent",
		title: "Waffle",
	},
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
	// The guest posture is a FACT about the server process (LH_GUEST_MODE),
	// read once per boot on the server and handed to the client tree here.
	const guest = isGuestMode();
	return (
		<html lang="en" className={`dark ${ui.variable} ${prose.variable}`}>
			<body className="min-h-dvh antialiased">
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<ServerEventsProvider>
				<AppearanceProvider>
					<GuestModeProvider value={guest}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{children}</AppShell>
								{/* WAFFLE FORK (docs/waffle.md #15): the live extraction
									journal — a fixed right drawer the dock's header toggles. */}
								<ExtractionLogPanel />
								{/* Which data store this window is on (the shell's
									?lh-client / ?lh-local marker). */}
							</ActivityProvider>
						</SidebarProvider>
					</GuestModeProvider>
				</AppearanceProvider>
			</ServerEventsProvider>
			<ModeBadge />
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
		</body>
		</html>
	);
}
