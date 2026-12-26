/**
 * CLOUD EMBEDDINGS (cloud wave, 2026-11) — the e5 worker's replacement.
 *
 * One OpenAI-compatible call: POST {base}/embeddings with a Bearer key. Only
 * providers the app stores a key for AND whose endpoint serves embeddings
 * are allowed (core/settings.ts WAFFLE_EMBEDDING_PROVIDERS): zai has no
 * embedding model, deepseek/anthropic/google are not OpenAI-compatible
 * here. A provider key rides in the same env var pi-ai reads
 * (core/auth-keys.ts AUTH_PROVIDER_KEYS), read env-first through keyValue.
 *
 * THE CONFIG (`waffle.embedding = { provider, model }`): explicit when the
 * record names both; otherwise the `cheap` slot's provider, and only when it
 * is allowlisted AND its key is present. Anything else = embeddings OFF —
 * `embeddingConfigured()` false, `searchSemantic` returns [], keyword
 * search unchanged.
 *
 * DIMENSIONS: every vector is EMBED_DIM floats. OpenAI's text-embedding-3-*
 * models take a `dimensions` parameter, so they are asked for exactly 384;
 * a provider that answers another width is a clear error (the job retries
 * and fails honestly rather than storing a row nothing can compare).
 */

import { resolveWaffle } from "../../../core/settings.ts";
import { readSettings } from "../../../store/settings.ts";
import { effectiveSettings } from "../../stores.ts";
import { keyValue } from "../../keys.ts";

/** The stored vector width — also the width every call really returns. */
export const EMBED_DIM = 384;

export interface EmbeddingConfig {
	provider: string;
	model: string;
	baseUrl: string;
	key: string;
}

/** How long one embeddings call may take. */
const EMBED_TIMEOUT_MS = 60_000;

/** The allowlisted providers' base URLs (the app's own table — the model
 *  catalogs' baseUrl is not an embeddings endpoint for mistral). */
const BASES: Readonly<Record<string, string>> = {
	openai: "https://api.openai.com/v1",
	mistral: "https://api.mistral.ai/v1",
	together: "https://api.together.xyz/v1",
	"vercel-ai-gateway": "https://ai-gateway.vercel.sh/v1",
};

/** The env var each allowlisted provider's key rides in (the no-drift pin
 *  is core/auth-keys.ts AUTH_PROVIDER_KEYS, tests pin the pair). */
export const EMBEDDING_KEY_VARS: Readonly<Record<string, string>> = {
	openai: "OPENAI_API_KEY",
	mistral: "MISTRAL_API_KEY",
	together: "TOGETHER_API_KEY",
	"vercel-ai-gateway": "AI_GATEWAY_API_KEY",
};

/** Each provider's embedding model, applied when the record names a
 *  provider but no model (the pi-ai chat catalogs carry no embedding
 *  models, so this table IS the model list). */
const EMBED_MODELS: Readonly<Record<string, string>> = {
	openai: "text-embedding-3-small",
	mistral: "mistral-embed",
	together: "BAAI/bge-large-en-v1.5",
	"vercel-ai-gateway": "openai/text-embedding-3-small",
};

/** text-embedding-3-* take `dimensions`; other models report native width. */
const DIMENSION_PARAM = /^text-embedding-3-/;

/** Strip a leading "openai/"-style provider prefix ("openai/x" → "x"); an
 *  org-scoped id like "BAAI/bge-…" keeps its slash — the id in the settings
 *  record and the PK must not depend on which door named the model. */
export function bareModelId(model: string): string {
	const slash = model.indexOf("/");
	return slash === -1 ? model : model.slice(slash + 1);
}

/** The record's explicit choice, else the cheap slot's provider (when it
 *  can embed), else null — the server-wide default rule. Pure of keys: the
 *  key gate is the caller's. */
function chosen(
	record: { provider?: string | null; model?: string | null },
	cheap: string | null,
): { provider: string; model: string } | null {
	if (typeof record.provider === "string" && record.provider !== "") {
		if (!(record.provider in BASES)) return null;
		const provider = record.provider;
		return { provider, model: bareModelId(record.model ?? EMBED_MODELS[provider]!) };
	}
	if (cheap === null || !(cheap in BASES)) return null;
	return { provider: cheap, model: bareModelId(EMBED_MODELS[cheap]!) };
}

/** The provider + model an owner's choice means, or null when embeddings
 *  are OFF for it (a provider outside the allowlist, or none at all). */
export function resolveEmbeddingChoice(
	embedding: { provider?: string | null; model?: string | null } | undefined,
): { provider: string; model: string } | null {
	return chosen(embedding ?? {}, effectiveSettings().models.cheap?.provider ?? null);
}

/** Resolve the embedding config from the settings record, or null (OFF). */
export function resolveEmbedding(): EmbeddingConfig | null {
	const picked = resolveEmbeddingChoice(resolveWaffle(readSettings()).embedding);
	if (picked === null) return null;
	const key = (keyValue(EMBEDDING_KEY_VARS[picked.provider] ?? "") ?? "").trim();
	if (key === "") return null;
	return { ...picked, baseUrl: BASES[picked.provider]!, key };
}

/** True when an embedding provider, model and key are all configured. */
export function embeddingConfigured(): boolean {
	return resolveEmbedding() !== null;
}

/**
 * Embed the given texts. Every vector must be EMBED_DIM floats; anything
 * else throws with the width the provider actually sent.
 */
export async function embedViaCloud(
	texts: readonly string[],
	config: EmbeddingConfig,
): Promise<number[][]> {
	const body: Record<string, unknown> = { model: config.model, input: [...texts] };
	if (DIMENSION_PARAM.test(config.model)) body.dimensions = EMBED_DIM;
	const response = await fetch(`${config.baseUrl}/embeddings`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${config.key}`,
		},
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
	});
	if (!response.ok) {
		const detail = (await response.text().catch(() => "")).slice(0, 300);
		throw new Error(`embeddings call failed: ${response.status}${detail === "" ? "" : ` ${detail}`}`);
	}
	const payload = (await response.json()) as { data?: Array<{ embedding?: unknown }> };
	const rows = Array.isArray(payload.data) ? payload.data : [];
	const vectors = rows.map((row) => (Array.isArray(row.embedding) ? row.embedding : []));
	if (vectors.length === 0) throw new Error("embeddings call returned no vectors");
	for (const vector of vectors) {
		if (vector.length !== EMBED_DIM) {
			throw new Error(
				`embedding model ${config.model} returned ${vector.length} dims, expected ${EMBED_DIM}`,
			);
		}
	}
	return vectors.map((vector) => vector as number[]);
}
