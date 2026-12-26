/**
 * The WAFFLE FORK's notes-map pipeline (docs/waffle.md, M1): parsed
 * segments → structure-aware chunks → PARALLEL map (bare extractors, no
 * digest) → per-chunk audit-locked merges → ONE consolidation reduce that
 * mints only cross-chunk chains → segment anchors reaching provenance.
 *
 * Chunk extractors and the consolidator share the extractor ROLE, so the
 * scripted engine answers by PROMPT SHAPE: a chunk prompt carries
 * "[[anchor]]" headers and no digest; the consolidation prompt carries
 * "THE GRAPH SO FAR (this source's merged findings)". That keeps parallel
 * call order irrelevant — every call's response derives from its own
 * prompt.
 *
 * Ledger: in-memory (the GraphStore port) — this suite never touches
 * data/graph. Chats: the real store (untouched — the notes door only).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { ParsedSegment } from "../src/agent/subagents/source-parse.ts";
import type { CoverageEntry, GraphChain, GraphNode, NotesSource } from "../src/core/contracts.ts";
import type { GraphStore } from "../src/core/ports.ts";
import { createExtractionPipeline, NotesImportError } from "../src/agent/subagents/extraction.ts";
import { chatStore } from "../src/store/chats.ts";

// ── fixtures ────────────────────────────────────────────────────────────────

/** Pull plain text out of a pi transcript context — USER messages only:
 *  the system prompt rides context.messages too, and its instructions
 *  mention "[[anchor]]" verbatim, which would poison prompt sniffing. */
function promptText(context: unknown): string {
	const messages = (context as { messages?: Array<{ role?: string; content?: unknown }> }).messages ?? [];
	const parts: string[] = [];
	for (const message of messages) {
		if (message.role === "system") continue;
		const content = message.content;
		if (typeof content === "string") parts.push(content);
		else if (Array.isArray(content)) {
			for (const part of content) {
				if (part && typeof part === "object" && "text" in (part as Record<string, unknown>)) {
					parts.push(String((part as Record<string, unknown>).text));
				}
			}
		}
	}
	return parts.join("\n");
}

/** A prompt-aware extractor engine: chunk prompts (they carry "[[anchor]]"
 *  headers) get one proposition per segment, anchored correctly; the
 *  consolidation prompt (it carries the source digest) gets the scripted
 *  consolidation chain instead. Every call derives its response from its
 *  own prompt, so PARALLEL call order cannot skew the script. */
/** A prompt-aware extractor engine FACTORY: the pipeline resolves a FRESH
 *  engine per stage call (engineFor), so every chunk job and the
 *  consolidation call get their own faux with one standing step — parallel
 *  call order cannot skew the script, because every call's response derives
 *  from its OWN prompt (chunk prompts carry "[[anchor]]" headers; the
 *  consolidation prompt carries the source digest). */
function segmentAwareExtractor(consolidation: { premises: string[]; conclusion: string } | { refuseWithProposition: boolean }): {
	engineFor: (role: string) => PiEngine | undefined;
	extractorCalls: () => string[];
} {
	const prompts: string[] = [];
	const step: FauxResponseStep = (context) => {
		const text = promptText(context);
		prompts.push(text);
		if (text.includes("THE GRAPH SO FAR (this source's merged findings)")) {
			if ("refuseWithProposition" in consolidation) {
				// The chains-only law violation: a consolidation that tries to
				// mint a node — refused by the validator on every attempt.
				return fauxAssistantMessage(
					[fauxToolCall("submit_findings", {
						propositions: [{ id: "p1", name: "Smuggled node", statement: "Consolidation must not create nodes.", aliases: [] }],
						chains: [],
					} as unknown as ToolCall["arguments"])],
					{ stopReason: "toolUse" },
				);
			}
			// Node ids are content-hashed (n_<hex>), minted at merge time —
			// reference the ids the DIGEST ITSELF carries (first two listed).
			const ids = [...text.matchAll(/^\s{2}(n_[0-9a-f]+) \|/gm)].map((m) => m[1]!);
			const premises = ids.slice(0, consolidation.premises.length);
			const conclusion = ids[consolidation.premises.length] ?? ids[0]!;
			return fauxAssistantMessage(
				[fauxToolCall("submit_findings", {
					propositions: [],
					chains: [{ premises, conclusion }],
				} as unknown as ToolCall["arguments"])],
				{ stopReason: "toolUse" },
			);
		}
		// Segment headers sit at LINE STARTS — matching there keeps the
		// system prompt's inline "[[anchor]]" mention out of the script.
		const anchors = [...text.matchAll(/^\[\[(.+?)\]\]/gm)].map((m) => m[1]!);
		const propositions = anchors.map((anchor, i) => ({
			id: `p${i + 1}`,
			name: `Idea from ${anchor}`,
			statement: `The proposition stated by segment ${anchor}.`,
			aliases: [],
			anchor,
		}));
		return fauxAssistantMessage(
			[fauxToolCall("submit_findings", { propositions, chains: [] } as unknown as ToolCall["arguments"])],
			{ stopReason: "toolUse" },
		);
	};
	const freshExtractor = (): PiEngine => {
		const faux = createFauxCore({});
		faux.setResponses([step]);
		return { model: faux.getModel(), streamFn: faux.streamSimple };
	};
	const freshAuditor = (): PiEngine => {
		const faux = createFauxCore({});
		faux.setResponses([
			(context) => {
				void context;
				return fauxAssistantMessage(
					[fauxToolCall("submit_review", { links: [] } as unknown as ToolCall["arguments"])],
					{ stopReason: "toolUse" },
				);
			},
		]);
		return { model: faux.getModel(), streamFn: faux.streamSimple };
	};
	return {
		engineFor: (role: string) => (role === "extractor" ? freshExtractor() : role === "auditor" ? freshAuditor() : undefined),
		extractorCalls: () => prompts,
	};
}

/** The auditor: identity links [] every time (chunk findings are distinct,
 *  so no linking is expected). Function step = standing response. */
function passThroughAuditor(): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses([
		(context) => {
			void context;
			return fauxAssistantMessage(
				[fauxToolCall("submit_review", { links: [] } as unknown as ToolCall["arguments"])],
				{ stopReason: "toolUse" },
			);
		},
	]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

/** Four small parsed segments (as source-parse.ts would emit for a 4-page
 *  PDF). Segment text lengths stay small; tests force chunk boundaries via
 *  a tiny chunk budget. */
function fourSegments(): ParsedSegment[] {
	return [1, 2, 3, 4].map((page) => ({
		anchor: `p${page}`,
		label: `page ${page}`,
		page,
		text: `Segment ${page} teaches its idea at reasonable length for a lecture slide body.`,
	}));
}

const memoryLedgers = () => {
	const nodes: GraphNode[] = [];
	const chains: GraphChain[] = [];
	const coverage: CoverageEntry[] = [];
	const sources = new Map<string, NotesSource>();
	const store: GraphStore = {
		appendNode: (n) => void nodes.push(structuredClone(n)),
		readNodes: () => nodes.map((n) => structuredClone(n)),
		appendChain: (c) => void chains.push(structuredClone(c)),
		readChains: () => chains.map((c) => structuredClone(c)),
		appendCheckpoint: () => {},
		readCheckpoints: () => [],
		appendCoverage: (e) => void coverage.push(structuredClone(e)),
		readCoverage: () => coverage.map((e) => structuredClone(e)),
		upsertSource: (s) => {
			const prev = sources.get(s.id);
			sources.set(s.id, { ...s, extractions: [...(prev?.extractions ?? [])] });
		},
		readSources: () => [...sources.values()].map((s) => ({ ...s, extractions: [...(s.extractions ?? [])] })),
		appendSourceUsage: () => {},
		readPositions: () => ({}),
		writePositions: () => {},
		rewriteLedgers: () => {},
	};
	return { nodes, chains, coverage, sources, store };
};

// ── the tests ───────────────────────────────────────────────────────────────

describe("waffle notes map (parallel + consolidation + anchors)", () => {
	it("segments chunk with anchors, the map runs bare, and consolidation connects the chunks", async () => {
		const ledgers = memoryLedgers();
		const { engineFor, extractorCalls } = segmentAwareExtractor({ premises: ["n_1"], conclusion: "n_2" });
		const pipeline = createExtractionPipeline({
			chatStore,
			graphStore: ledgers.store,
			getChunkTokens: () => 50, // ~4 tok/segment body → the 4 segments land in 2 chunks
			getExtractionParallelism: () => 2,
			engineFor: engineFor as never,
		});
		const stats = await pipeline.importNotes({
			filePath: "/vault/lecture.pdf",
			text: fourSegments().map((s) => `[[${s.anchor}]] (${s.label})\n\n${s.text}`).join("\n\n"),
			segments: fourSegments(),
		});

		// Every segment became a node, each carrying ITS anchor in provenance.
		assert.equal(ledgers.nodes.length, 4);
		const byAnchor = new Map(ledgers.nodes.map((n) => [n.provenance[0]?.anchor as string, n]));
		for (const page of [1, 2, 3, 4]) {
			assert.ok(byAnchor.get(`p${page}`), `the p${page} node exists`);
			assert.equal(byAnchor.get(`p${page}`)!.name, `Idea from p${page}`);
		}

		// The map ran BARE: no chunk extractor saw a digest…
		const chunkCalls = extractorCalls().filter((p) => !p.includes("THE GRAPH SO FAR (this source's merged findings)"));
		assert.ok(chunkCalls.length >= 2, `expected ≥2 chunk calls, got ${chunkCalls.length}`);
		assert.ok(chunkCalls.every((p) => !p.includes("THE GRAPH SO FAR")), "chunk extractors stay digest-blind");
		// …and every anchor a chunk saw was validated: the props carry them.
		assert.ok(chunkCalls.every((p) => p.includes("[[p")), "chunk views carry [[anchor]] headers");

		// The consolidation call saw the merged digest with verbatim ids…
		const consolidationCalls = extractorCalls().filter((p) => p.includes("THE GRAPH SO FAR (this source's merged findings)"));
		assert.equal(consolidationCalls.length, 1, "exactly one reduce call per multi-chunk source");
		assert.match(consolidationCalls[0]!, /n_[0-9a-f]+ \| Idea from p\d+/);
		assert.ok(
			consolidationCalls[0]!.includes("SOURCE (already extracted chunk by chunk)"),
			"the reduce call carries the synthesis prompt shape",
		);
		// …and its cross-chunk chain merged into the ledger.
		assert.equal(ledgers.chains.length, 1, "the synthesis chain merged");
		assert.equal(stats.nodes, 4);
		assert.ok((stats.chains ?? 0) >= 1);
	});

	it("a hallucinated anchor is refused at the seam — the import fails honestly, nothing merges", async () => {
		const ledgers = memoryLedgers();
		const faux = createFauxCore({});
		// Four attempts (the extractor's turn budget), every one citing a
		// segment this chunk does not carry.
		faux.setResponses(
			Array.from({ length: 4 }, () => (context) => {
				void context;
				return fauxAssistantMessage(
					[fauxToolCall("submit_findings", {
						propositions: [{ id: "p1", name: "Idea", statement: "An idea claiming a far-away segment.", aliases: [], anchor: "p99" }],
						chains: [],
					} as unknown as ToolCall["arguments"])],
					{ stopReason: "toolUse" },
				);
			}),
		);
		const pipeline = createExtractionPipeline({
			chatStore,
			graphStore: ledgers.store,
			extractor: { model: faux.getModel(), streamFn: faux.streamSimple },
			auditor: passThroughAuditor(),
		});
		await assert.rejects(
			pipeline.importNotes({
				filePath: "/vault/hallucinating.md",
				text: "[[p1]] (page 1)\n\nSome text.",
				segments: [{ anchor: "p1", label: "page 1", page: 1, text: "Some text." }],
			}),
			(error: unknown) => {
				assert.ok(error instanceof NotesImportError);
				assert.equal(error.outcome, "failed");
				// Every attempt repeated the same hallucinated anchor, so the
				// turn budget exhausted without a valid submit.
				assert.match(error.message, /never submitted/);
				return true;
			},
		);
		assert.equal(ledgers.nodes.length, 0, "a refused submit checkpoints nothing");
	});

	it("a consolidator that tries to mint nodes is refused — and the import still completes on its chunks", async () => {
		const ledgers = memoryLedgers();
		const { engineFor } = segmentAwareExtractor({ refuseWithProposition: true });
		const pipeline = createExtractionPipeline({
			chatStore,
			graphStore: ledgers.store,
			getChunkTokens: () => 50,
			getExtractionParallelism: () => 2,
			engineFor: engineFor as never,
		});
		// The chunks merge fine; only the synthesis violates the law — the
		// run resolves on its chunks (isolation, not a partial failure).
		const stats = await pipeline.importNotes({
			filePath: "/vault/smuggling.pdf",
			text: fourSegments().map((s) => s.text).join("\n\n"),
			segments: fourSegments(),
		});
		assert.equal(stats.nodes, 4);
		assert.equal(ledgers.nodes.length, 4);
		assert.equal(ledgers.chains.length, 0, "the refused consolidation merged nothing");
	});

	it("a single-chunk source skips consolidation entirely (nothing can span)", async () => {
		const ledgers = memoryLedgers();
		const { engineFor, extractorCalls } = segmentAwareExtractor({ premises: ["n_1"], conclusion: "n_2" });
		const pipeline = createExtractionPipeline({
			chatStore,
			graphStore: ledgers.store,
			getChunkTokens: () => 4096,
			getExtractionParallelism: () => 4,
			engineFor: engineFor as never,
			auditor: passThroughAuditor(),
		});
		await pipeline.importNotes({
			filePath: "/vault/short.md",
			text: "[[p1]] (page 1)\n\nOne small segment.",
			segments: [{ anchor: "p1", label: "page 1", page: 1, text: "One small segment." }],
		});
		assert.equal(extractorCalls().length, 1, "the map only — no reduce call for a single chunk");
		assert.equal(ledgers.nodes.length, 1);
		assert.equal(ledgers.chains.length, 0);
	});

	it("the anchor-free legacy path (plain text, no segments) still imports — no anchors in provenance", async () => {
		const ledgers = memoryLedgers();
		const faux = createFauxCore({});
		faux.setResponses([
			(context) => {
				const text = promptText(context);
				// No [[anchor]] headers in a plain-text chunk — the extractor
				// omits the optional field entirely.
				assert.ok(!text.includes("[["));
				return fauxAssistantMessage(
					[fauxToolCall("submit_findings", {
						propositions: [{ id: "p1", name: "Plain idea", statement: "A proposition from plain notes.", aliases: [] }],
						chains: [],
					} as unknown as ToolCall["arguments"])],
					{ stopReason: "toolUse" },
				);
			},
		]);
		const pipeline = createExtractionPipeline({
			chatStore,
			graphStore: ledgers.store,
			extractor: { model: faux.getModel(), streamFn: faux.streamSimple },
			auditor: passThroughAuditor(),
		});
		await pipeline.importNotes({ filePath: "/vault/notes.md", text: "Just some plain notes text." });
		const node = ledgers.nodes[0]!;
		assert.equal(node.provenance[0]?.anchor, undefined, "no segments → no anchor, exactly the upstream shape");
	});
});
