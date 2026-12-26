"use client";

/**
 * THE OFFLINE BADGE + THE DRAIN LOOP (segment 06, task 06.4, design §8.1,
 * §11.1) — the other half of the outbox promise: a capture queued while the
 * host was away must send itself when the host returns, exactly once.
 *
 * WHERE IT RUNS: `useOutboxDrain` is mounted once by the nav block (the
 * sidebar is always in the app frame), so there is ONE loop per window. It
 * drains on mount, on the browser's `online` event, on every outbox change
 * (a new capture, an undo), and every 30 s WHILE something is pending.
 *
 * BACKOFF: a transient failure retries on 1 s, 2 s, 4 s, … capped at 30 s
 * (the timer is the backoff; the 30 s interval stays as the floor).
 * A permanent 4xx is parked by `drain` and never retried, so the loop cannot
 * spin on a validation error forever.
 *
 * The badge itself is presentational (`OfflineBadge`): `n queued` in gold,
 * hidden at zero — the one gold surface the offline state is allowed.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { sendOutboxOp } from "@/components/waffle/capture-dialog";
import { drain, OUTBOX_CHANGED_EVENT, pendingCount } from "@/lib/outbox";

/** The retry ladder: 1 s, 2 s, 4 s, 8 s, 16 s, then 30 s for every further
 *  attempt (the design's cap). Pure — pinned directly. */
export function backoffDelayMs(attempt: number): number {
	const step = Math.max(1, Math.trunc(attempt));
	return Math.min(1000 * 2 ** (step - 1), 30_000);
}

/** `n queued` in gold; nothing at zero. */
export function OfflineBadge({ count }: { count: number }) {
	if (count <= 0) return null;
	return (
		<span
			data-testid="waffle-offline-badge"
			data-count={count}
			title={`${count} capture${count === 1 ? "" : "s"} waiting for the host`}
			className="shrink-0 text-[11px] tabular-nums text-lh-gold"
		>
			{count} queued
		</span>
	);
}

interface OutboxDrainState {
	pending: number;
	retrying: boolean;
}

/** One drain loop for the window. Returns the queue depth for the badge. */
export function useOutboxDrain(): OutboxDrainState {
	const [pending, setPending] = useState(0);
	const [retrying, setRetrying] = useState(false);

	const mounted = useRef(false);
	const running = useRef(false);
	const attempt = useRef(0);
	const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const intervalTimer = useRef<ReturnType<typeof setInterval> | null>(null);

	const publish = useCallback((next: number) => {
		if (mounted.current) setPending(next);
	}, []);

	// The drain body lives in a ref so the backoff timer and the mount effect
	// always call the latest closure without re-arming themselves.
	const runRef = useRef<() => Promise<void>>(() => Promise.resolve());

	const scheduleRetry = useCallback((delay: number) => {
		if (retryTimer.current !== null) clearTimeout(retryTimer.current);
		retryTimer.current = setTimeout(() => {
			retryTimer.current = null;
			void runRef.current();
		}, delay);
	}, []);

	const run = useCallback(async () => {
		if (running.current) return;
		running.current = true;
		try {
			const result = await drain(sendOutboxOp);
			publish(result.remaining);
			if (result.retrying && result.remaining > 0) {
				attempt.current += 1;
				if (mounted.current) setRetrying(true);
				scheduleRetry(backoffDelayMs(attempt.current));
			} else {
				attempt.current = 0;
				if (retryTimer.current !== null) {
					clearTimeout(retryTimer.current);
					retryTimer.current = null;
				}
				if (mounted.current) setRetrying(false);
			}
		} catch {
			// A storage hiccup backs off like a transport failure; the op stays.
			attempt.current += 1;
			scheduleRetry(backoffDelayMs(attempt.current));
		} finally {
			running.current = false;
		}
	}, [publish, scheduleRetry]);
	runRef.current = run;

	useEffect(() => {
		mounted.current = true;

		/** Read the depth; when something is waiting, drain it now. */
		const kick = async () => {
			try {
				const count = await pendingCount();
				publish(count);
				if (count > 0) await runRef.current();
			} catch {
				/* storage unavailable: nothing to show, nothing to send */
			}
		};

		void kick();
		const onOnline = () => {
			attempt.current = 0;
			void kick();
		};
		const onOutboxChanged = () => void kick();
		window.addEventListener("online", onOnline);
		window.addEventListener(OUTBOX_CHANGED_EVENT, onOutboxChanged);
		// The 30 s heartbeat only matters while something is pending; `kick`
		// checks the depth, so an idle app costs one IndexedDB read per tick.
		intervalTimer.current = setInterval(() => void kick(), 30_000);

		return () => {
			mounted.current = false;
			window.removeEventListener("online", onOnline);
			window.removeEventListener(OUTBOX_CHANGED_EVENT, onOutboxChanged);
			if (intervalTimer.current !== null) clearInterval(intervalTimer.current);
			if (retryTimer.current !== null) clearTimeout(retryTimer.current);
		};
	}, [publish]);

	return { pending, retrying };
}
