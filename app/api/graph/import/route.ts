/**
 * POST /api/graph/import — the format-agnostic front door's transport
 * (vision §1, 2026-09-13): raw personal-notes files in, one extraction run
 * per file through the SAME pipeline the sessions use. Multipart form data
 * (field "files", any text format — the extractor is format-agnostic); the
 * pipeline mints a deterministic source id per file path, persists the
 * source record (the file's provenance + the run's usage), and runs
 * extractor → auditor → merger over the raw text.
 *
 * Small concurrency cap: the model calls are the slow part, and a burst of
 * 25 simultaneous runs would trip provider rate limits — a 3-wide worker
 * pool keeps the run registry (the dock's status chips) and the ledgers
 * healthy. The dock's chips + graph refetch track progress live through
 * /api/graph/status, as with session runs.
 */
import { extraction, NotesImportError, parseSource } from "@/src/server";
import {
	ModelsNotConfiguredError,
	PROVIDER_KEY_MISSING_CODE,
	ProviderKeyMissingError,
	type EmissionStats,
} from "@/src/core";

export const dynamic = "force-dynamic";

interface ImportResult {
	requestIndex: number;
	outcome: "completed" | "failed" | "partial" | "aborted" | "busy";
	filePath: string;
	ok: boolean;
	stats?: EmissionStats;
	error?: string;
	/** The machine discriminator when ok:false is a config refusal — the
	 * BYOK models refusal (owner, 2026-09-22) or the provider-key refusal
	 * (2026-09-25); the client can open the setup/keys flow off it. */
	code?: "models_not_configured" | (typeof PROVIDER_KEY_MISSING_CODE);
	missing?: string[];
	/** The key-refusal specifics (provider_key_missing only). */
	provider?: string;
	slots?: string[];
	/** WAFFLE FORK (M1): non-fatal parse observations (scanned pages, …). */
	warning?: string;
}

export async function POST(request: Request) {
	// A body the transport cannot parse (too large, cut off, wrong boundary)
	// must still answer JSON: an empty 500 is what the import UI reports as
	// "Invalid import response", hiding the real cause.
	let form: FormData;
	try {
		form = await request.formData();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const tooLarge = /body|boundary|exceed|limit/i.test(message);
		return Response.json(
			{
				results: [] as ImportResult[],
				error: tooLarge
					? "The upload could not be read — it may exceed the server's body limit."
					: "The upload could not be read.",
			},
			{ status: tooLarge ? 413 : 400 },
		);
	}
	const files = form.getAll("files").filter((f): f is File => f instanceof File);
	if (files.length === 0) {
		return Response.json({ results: [] as ImportResult[], error: "no files" }, { status: 400 });
	}

	// SUBJECT (owner, 2026-11-03): the folder a file came from — the graph's
	// subject toggles group documents by it. One request may carry one
	// subject (the queue sends one file per request), or a per-file list.
	const subjectRaw = form.get("subject");
	const subject =
		typeof subjectRaw === "string" && subjectRaw.trim() !== ""
			? subjectRaw.trim().slice(0, 80)
			: undefined;
	// RELATIVE PATHS: a folder picker knows where each file sat; keeping that
	// path is what makes "Documents/Uni/Bahasa Melayu/Week 1.pdf" legible as
	// a source (and stable across re-imports). Older callers send none.
	const pathValues = form
		.getAll("paths")
		.filter((value): value is string => typeof value === "string");
	const relativePath = (requestIndex: number, fallback: string): string => {
		const raw = pathValues[requestIndex];
		if (raw === undefined) return fallback;
		const cleaned = raw
			.replace(/\\/g, "/")
			.split("/")
			.filter((segment) => segment !== "" && segment !== "." && segment !== "..")
			.join("/")
			.slice(0, 240);
		return cleaned === "" ? fallback : cleaned;
	};

	const results: ImportResult[] = [];
	const queue = files.map((file, requestIndex) => ({ file, requestIndex }));
	const workers = Array.from({ length: Math.min(3, files.length) }, async () => {
		for (;;) {
			const next = queue.shift();
			if (!next) return;
			const { file, requestIndex } = next;
			const filePath = relativePath(requestIndex, file.name);
			try {
				// WAFFLE FORK (M1): the PARSE STAGE. Uploads are no longer read
				// as raw text (a PDF arrived as binary garbage and extracted to
				// nothing) — parseSource converts PDF/PPTX/DOCX/HTML/MD into
				// clean text + anchored segments, and the pipeline chunks by
				// segment. A parse failure fails THIS file with a clear
				// message; it never reaches the model.
				const parsed = await parseSource(file.name, new Uint8Array(await file.arrayBuffer()));
				const stats = await extraction.importNotes({
					filePath,
					text: parsed.text,
					segments: parsed.segments,
					...(subject === undefined ? {} : { subject }),
				});
				const scanned = parsed.scannedPages.length > 0
					? `${parsed.scannedPages.length} page(s) looked scanned and yielded no text (vision transcription is not wired yet) — re-run those through OCR or import a text layer.`
					: undefined;
				results.push({ filePath, requestIndex, outcome: "completed", ok: true, stats, warning: scanned });
			} catch (err) {
				if (err instanceof ModelsNotConfiguredError) {
					results.push({
						filePath,
						ok: false,
						requestIndex, outcome: "failed",
						error: err.envelope.error,
						code: "models_not_configured",
						missing: err.envelope.missing,
					});
					continue;
				}
				if (err instanceof ProviderKeyMissingError) {
					results.push({
						filePath,
						ok: false,
						requestIndex, outcome: "failed",
						error: err.envelope.error,
						code: PROVIDER_KEY_MISSING_CODE,
						provider: err.envelope.provider,
						slots: err.envelope.slots,
					});
					continue;
				}
				results.push({
					filePath, requestIndex, ok: false,
					outcome: err instanceof NotesImportError ? err.outcome : "failed",
					...(err instanceof NotesImportError ? { stats: err.partialStats } : {}),
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	});
	await Promise.all(workers);
	return Response.json({ results });
}