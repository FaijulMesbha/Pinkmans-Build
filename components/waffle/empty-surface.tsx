/**
 * THE QUIET EMPTY SURFACE (segment 06).
 *
 * Waffle's blank states are one line, never an illustration (design §8.5,
 * §12.3): the surface says what it is, then what to do next — the capture
 * hint is the one affordance every empty screen offers. Used by Today's
 * placeholder (segment 10 replaces the page's body, not this primitive),
 * the Inbox's empty log, and `/memory` until collections land.
 *
 * Presentational only: no hooks, no window access, SSR- and client-safe.
 *
 * Segment 26.5: an empty surface may carry ONE quiet card (Today mounts the
 * compact insights card there). The slot is optional, so every other empty
 * state stays one line.
 */

import type { ReactNode } from "react";

export function EmptySurface({
	title,
	line,
	hint,
	insights,
	testid = "empty-surface",
}: {
	/** The surface name, set in the app's serif title voice. */
	title: string;
	/** One quiet sentence — what lives here (or will). */
	line?: string;
	/** The capture affordance, in the mono chrome register. */
	hint?: string;
	/** One compact card under the line — Today's "This week" numbers. */
	insights?: ReactNode;
	testid?: string;
}) {
	return (
		<section
			data-testid={testid}
			className="flex min-h-[60vh] flex-col items-center justify-center gap-2 px-6 text-center"
		>
			<h1 className="font-title text-2xl tracking-tight">{title}</h1>
			{line ? (
				<p className="max-w-sm font-prose text-sm text-muted-foreground">{line}</p>
			) : null}
			{hint ? (
				<p className="text-xs uppercase tracking-widest text-muted-foreground/60">{hint}</p>
			) : null}
			{insights === undefined ? null : (
				<div data-testid="empty-surface-insights" className="mt-2 w-full max-w-xs">
					{insights}
				</div>
			)}
		</section>
	);
}
