"use client";

/**
 * Settings → Documents (owner, 2026-11-03) — the folder auto-sync surface.
 *
 * The sync itself lives in the Electron main process (electron/folder-sync.cjs)
 * because only it can read the owner's disk. This section is the remote
 * control: pick the folder, arm the startup pass, run one now, and watch the
 * last run. In a browser the section is honest about being unavailable —
 * a web page cannot read `~/Documents/Uni`, and pretending otherwise would
 * waste the owner's time.
 */

import { useCallback, useEffect, useState } from "react";
import { FileTextIcon, FolderOpenIcon, RefreshCwIcon } from "lucide-react";
import { SettingsGroup, SettingsRow, Toggle } from "./controls.tsx";
import type { FolderSyncStatus } from "@/lib/desktop-sync";

function whenLabel(iso: string): string {
	const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
	if (mins < 1) return "just now";
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.round(mins / 60);
	if (hours < 24) return `${hours}h ago`;
	return `${Math.round(hours / 24)}d ago`;
}

export function DocumentsSection() {
	const bridge = typeof window === "undefined" ? undefined : window.lh?.sync;
	const [status, setStatus] = useState<FolderSyncStatus | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const read = useCallback(async () => {
		if (!bridge) return;
		try {
			setStatus(await bridge.status());
			setError(null);
		} catch {
			setError("The folder-sync service is not answering.");
		}
	}, [bridge]);

	useEffect(() => {
		void read();
	}, [read]);

	useEffect(() => {
		if (!bridge) return;
		const off = bridge.onChange((snapshot) => setStatus(snapshot));
		return off;
	}, [bridge]);

	const run = useCallback(
		async (action: () => Promise<FolderSyncStatus>) => {
			if (!bridge || busy) return;
			setBusy(true);
			setError(null);
			try {
				setStatus(await action());
			} catch (cause) {
				setError(cause instanceof Error ? cause.message : "The action failed.");
			} finally {
				setBusy(false);
			}
		},
		[bridge, busy],
	);

	if (!bridge) {
		return (
			<SettingsGroup label="Folder sync" testid="documents-desktop-only">
				<p className="text-xs leading-relaxed text-muted-foreground">
					Folder sync runs in the desktop app, because only the desktop app can read a folder on
					this machine. In the browser, use <span className="text-foreground">Import notes… → Choose a folder</span>{" "}
					on the Graph page — it imports the same formats, one file at a time, with a retry queue.
				</p>
			</SettingsGroup>
		);
	}

	const folder = status?.folder ?? null;
	return (
		<>
			<SettingsGroup label="Startup import" testid="documents-sync">
				<SettingsRow
					label="Sync a folder on startup"
					hint="New or changed files are imported once, in the background. Nothing is deleted from the graph when a file disappears from disk."
				>
					<Toggle
						checked={status?.enabled ?? false}
						label="Sync a folder on startup"
						disabled={status === null || busy}
						onChange={(enabled) => void run(() => bridge.configure({ enabled }))}
					/>
				</SettingsRow>

				<SettingsRow label="Folder" hint={folder ?? "No folder chosen yet."}>
					<div className="flex items-center gap-1.5">
						<button
							type="button"
							data-testid="documents-choose-folder"
							disabled={busy}
							onClick={() => void run(() => bridge.chooseFolder())}
							className="flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
						>
							<FolderOpenIcon className="size-3" aria-hidden="true" />
							Choose…
						</button>
						{folder !== null ? (
							<button
								type="button"
								data-testid="documents-clear-folder"
								disabled={busy}
								onClick={() => void run(() => bridge.configure({ folder: null, enabled: false }))}
								className="rounded-md px-1.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
							>
								Clear
							</button>
						) : null}
					</div>
				</SettingsRow>

				<div className="flex items-center gap-2">
					<button
						type="button"
						data-testid="documents-sync-now"
						disabled={busy || status?.running === true || folder === null}
						onClick={() => void run(() => bridge.now())}
						className="flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11"
					>
						<RefreshCwIcon className={`size-3 ${status?.running ? "animate-spin" : ""}`} aria-hidden="true" />
						{status?.running ? "Syncing…" : "Sync now"}
					</button>
					{status?.lastRun ? (
						<span className="text-[11px] text-muted-foreground" data-testid="documents-last-run">
							{whenLabel(status.lastRun.at)} · {status.lastRun.imported} imported ·{" "}
							{status.lastRun.skipped} unchanged
							{status.lastRun.failed > 0 ? ` · ${status.lastRun.failed} failed` : ""}
						</span>
					) : null}
				</div>
				{error !== null ? (
					<p className="text-xs text-muted-foreground" data-testid="documents-error">
						{error}
					</p>
				) : null}
				<p className="text-[11px] leading-relaxed text-muted-foreground/70">
					The subject is the first folder under the chosen root — choose <code>Documents/Uni</code> and
					{" "}<code>Uni/Bahasa Melayu/Week 1.pdf</code> files under “Bahasa Melayu”. PDF, PowerPoint, Word,
					HTML, Markdown and text; files over 60 MB are reported, not uploaded.
				</p>
			</SettingsGroup>

			{status !== null && status.items.length > 0 ? (
				<SettingsGroup label="Recent files" testid="documents-recent">
					<ul className="m-0 flex max-h-52 list-none flex-col gap-1 overflow-y-auto p-0">
						{status.items
							.slice()
							.reverse()
							.map((item) => (
								<li
									key={`${item.path}:${item.at}`}
									className="flex items-start gap-2 rounded-md border border-border/60 bg-background px-2 py-1 text-xs"
								>
									<FileTextIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
									<span className="min-w-0 flex-1">
										<span className="block truncate text-foreground" title={item.path}>
											{item.name}
										</span>
										<span className="block truncate text-[10px] text-muted-foreground">
											{item.subject} ·{" "}
											{item.status === "done"
												? `done · ${item.nodes ?? 0} node${(item.nodes ?? 0) === 1 ? "" : "s"}`
												: item.status === "importing"
													? "importing…"
													: item.error ?? "failed"}
										</span>
									</span>
									<span
										aria-hidden="true"
										className={
											item.status === "done"
												? "mt-1 size-1.5 shrink-0 rounded-full bg-emerald-400"
												: item.status === "failed"
													? "mt-1 size-1.5 shrink-0 rounded-full bg-red-400"
													: "mt-1 size-1.5 shrink-0 rounded-full bg-amber-400"
										}
									/>
								</li>
							))}
					</ul>
				</SettingsGroup>
			) : null}
		</>
	);
}
