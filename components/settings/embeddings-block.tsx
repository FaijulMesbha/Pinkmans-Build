"use client";

/**
 * Settings → Providers → Embeddings (cloud wave, 2026-11).
 *
 * The `waffle.embedding = { provider, model }` record the cloud embedder
 * reads (ml/cloud-embed.ts). No local inference: semantic search is an
 * OpenAI-compatible `/embeddings` call to one of the four allowlisted
 * providers, and only when that provider's key is stored. Without a key
 * embeddings are OFF and search falls back to keyword — said plainly here.
 *
 * Write seam: the `waffle` section's own PATCH (the Waffle section's
 * precedent — it is not a registered `PUT /api/settings/[section]`).
 * Reindex is POST /api/waffle/ml/reindex.
 */

import { useCallback, useEffect, useState } from "react";
import { newWriteKey } from "@/lib/outbox";
import { WAFFLE_EMBEDDING_PROVIDERS } from "@/src/core";
import { CommitInput, SettingsGroup, SettingsRow, ThinSelect } from "./controls.tsx";

const WRITE_URL = "/api/waffle/insights/settings";

/** Each allowlisted provider's key (the app's EMBEDDING_KEY_VARS mirror —
 *  tests pin the pair), so the block can say whether it WOULD run. */
const KEY_VARS: Readonly<Record<string, string>> = {
	openai: "OPENAI_API_KEY",
	mistral: "MISTRAL_API_KEY",
	together: "TOGETHER_API_KEY",
	"vercel-ai-gateway": "AI_GATEWAY_API_KEY",
};

const OFF =
	"Embeddings are off — no allowlisted embedding key is stored, so semantic search falls back to keyword.";

export function EmbeddingsBlock() {
	const [provider, setProvider] = useState("");
	const [model, setModel] = useState("");
	const [present, setPresent] = useState<string[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		Promise.all([
			fetch("/api/settings", { cache: "no-store" })
				.then((r) => (r.ok ? r.json() : null))
				.then((body: { settings?: { waffle?: { embedding?: { provider?: string; model?: string } } } } | null) => {
					if (cancelled) return;
					setProvider(body?.settings?.waffle?.embedding?.provider ?? "");
					setModel(body?.settings?.waffle?.embedding?.model ?? "");
				}),
			fetch("/api/keys", { cache: "no-store" })
				.then((r) => (r.ok ? r.json() : null))
				.then((body: { keys?: { id: string; present: boolean }[] } | null) => {
					if (cancelled) return;
					setPresent((body?.keys ?? []).filter((k) => k.present).map((k) => k.id));
				}),
		]).catch(() => {
			if (!cancelled) setError("Couldn’t read the embedding settings.");
		});
		return () => {
			cancelled = true;
		};
	}, []);

	const write = useCallback(async (next: { provider?: string; model?: string }): Promise<void> => {
		setError(null);
		setMessage(null);
		try {
			const response = await fetch(WRITE_URL, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ embedding: next }),
			});
			const body = (await response.json().catch(() => null)) as
				| { embedding?: { provider: string | null; model: string | null }; error?: string }
				| null;
			if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
			setProvider(body?.embedding?.provider ?? "");
			setModel(body?.embedding?.model ?? "");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Couldn’t save that setting.");
		}
	}, []);

	const reindex = useCallback(async (): Promise<void> => {
		setBusy(true);
		setError(null);
		setMessage(null);
		try {
			const response = await fetch("/api/waffle/ml/reindex", {
				method: "POST",
				headers: { "Idempotency-Key": newWriteKey() },
			});
			const body = (await response.json()) as { count?: number; error?: string };
			if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
			setMessage(`${body.count ?? 0} item(s) queued — search improves as the queue drains.`);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "The reindex failed.");
		} finally {
			setBusy(false);
		}
	}, []);

	const keyed = provider !== "" && present.includes(KEY_VARS[provider] ?? "");

	return (
		<SettingsGroup label="Embeddings" testid="group-embeddings">
			<SettingsRow
				label="Provider"
				hint="Cloud embedding calls for meaning search. No local model runs."
			>
				<ThinSelect
					value={provider}
					ariaLabel="Embedding provider"
					testid="embedding-provider"
					// The record stores a provider only with its model, so a new
					// provider starts on its default model (the server's table).
					onChange={(next) => void write({ provider: next, model: "" })}
				>
					<option value="">Off</option>
					{WAFFLE_EMBEDDING_PROVIDERS.map((id) => (
						<option key={id} value={id}>
							{id}
						</option>
					))}
				</ThinSelect>
			</SettingsRow>
			<SettingsRow label="Model" hint="The provider's embedding model id; blank uses its default.">
				<CommitInput
					value={model}
					ariaLabel="Embedding model"
					testid="embedding-model"
					placeholder="provider default"
					onCommit={(next) => void write({ provider, model: next })}
				/>
			</SettingsRow>
			<div className="flex flex-wrap items-center gap-2">
				<button
					type="button"
					data-testid="embedding-reindex"
					disabled={busy}
					onClick={() => void reindex()}
					className="rounded-md border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
				>
					{busy ? "Working…" : "Reindex"}
				</button>
				{keyed ? null : (
					<span data-testid="embedding-off" className="text-xs text-muted-foreground/70">
						{OFF}
					</span>
				)}
			</div>
			{message !== null && (
				<p className="text-xs text-muted-foreground" data-testid="embedding-message">
					{message}
				</p>
			)}
			{error !== null && (
				<p className="text-xs text-muted-foreground" data-testid="embedding-error">
					{error}
				</p>
			)}
		</SettingsGroup>
	);
}
