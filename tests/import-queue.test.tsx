/**
 * THE IMPORT QUEUE (owner, 2026-11-03) — one file per request, in order,
 * with a bounded retry on transient refusals.
 *
 * The owner's report was "too many documents and it just refuses". This
 * pins the replacement's two load-bearing behaviours: a batch becomes N
 * single-file requests (so a body cap or a rate limiter cannot fail the
 * batch), and a 503 retries before the item is marked failed.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { subjectFromRelativePath, useNotesImportQueue } from "../components/notes-import.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let current: ReturnType<typeof useNotesImportQueue>;

async function mount() {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	function Harness() {
		current = useNotesImportQueue();
		return null;
	}
	await act(async () => {
		root!.render(<Harness />);
	});
}

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	root = undefined;
	host?.remove();
	host = undefined;
	globalThis.fetch = originalFetch;
});

const succeeded = (filePath: string) =>
	Response.json({
		results: [{ requestIndex: 0, filePath, ok: true, outcome: "completed", stats: { nodes: 2 } }],
	});

it("derives per-file subjects from a folder pick", () => {
	assert.equal(subjectFromRelativePath("Uni/Bahasa Melayu/Week 1.pdf"), "Bahasa Melayu");
	assert.equal(subjectFromRelativePath("Uni/Sem 5/Linguistics/Week 1.pdf"), "Sem 5");
	assert.equal(subjectFromRelativePath("Uni/Loose.pdf"), null, "a root file has no subject");
	assert.equal(subjectFromRelativePath("Loose.pdf"), null);
});

it("sends one file per request, carries the subject and relative path", async () => {
	await mount();
	const bodies: FormData[] = [];
	globalThis.fetch = async (_url, init) => {
		const form = init?.body as FormData;
		bodies.push(form);
		const file = form.get("files") as File;
		assert.equal(form.getAll("files").length, 1, "exactly one file per request");
		assert.equal(form.get("subject"), "Bahasa Melayu");
		assert.equal(form.get("paths"), "Week 1.md");
		return succeeded("Week 1.md");
	};
	await act(async () => {
		current.enqueue([new File(["one"], "Week 1.md")], "Bahasa Melayu");
		await new Promise((resolve) => setTimeout(resolve, 250));
	});
	assert.equal(bodies.length, 1);
	assert.equal(current.items.length, 1);
	assert.equal(current.items[0]!.status, "done");
	assert.equal(current.items[0]!.stats?.nodes, 2);
	assert.equal(current.importing, false);
});

it("processes a batch one at a time and preserves order", async () => {
	await mount();
	const seen: string[] = [];
	globalThis.fetch = async (_url, init) => {
		const file = (init?.body as FormData).get("files") as File;
		seen.push(file.name);
		await new Promise((resolve) => setTimeout(resolve, 5));
		return succeeded(file.name);
	};
	await act(async () => {
		current.enqueue([new File(["a"], "a.md"), new File(["b"], "b.md"), new File(["c"], "c.md")], null);
		await new Promise((resolve) => setTimeout(resolve, 700));
	});
	assert.deepEqual(seen, ["a.md", "b.md", "c.md"]);
	assert.deepEqual(current.items.map((item) => item.status), ["done", "done", "done"]);
});

it("retries a transient 503 and then succeeds", async () => {
	await mount();
	let attempts = 0;
	globalThis.fetch = async (_url, init) => {
		attempts += 1;
		if (attempts === 1) {
			return Response.json({ error: "synthetic busy" }, { status: 503 });
		}
		const file = (init?.body as FormData).get("files") as File;
		return succeeded(file.name);
	};
	await act(async () => {
		current.enqueue([new File(["x"], "x.md")], null);
		await new Promise((resolve) => setTimeout(resolve, 1_400));
	});
	assert.equal(attempts, 2, "one retry after the 750 ms backoff");
	assert.equal(current.items[0]!.status, "done");
	assert.equal(current.items[0]!.attempt, 2);
});

it("does not retry a permanent 400 and exposes the error", async () => {
	await mount();
	let attempts = 0;
	globalThis.fetch = async () => {
		attempts += 1;
		return Response.json({ error: "no files" }, { status: 400 });
	};
	await act(async () => {
		current.enqueue([new File(["x"], "x.md")], null);
		await new Promise((resolve) => setTimeout(resolve, 300));
	});
	assert.equal(attempts, 1);
	assert.equal(current.items[0]!.status, "failed");
	assert.match(current.items[0]!.error ?? "", /HTTP 400/);
});

it("retry resets a failed item and clearFinished drops settled rows", async () => {
	await mount();
	let attempts = 0;
	globalThis.fetch = async (_url, init) => {
		attempts += 1;
		if (attempts === 1) {
			return Response.json({ error: "nope" }, { status: 400 });
		}
		const file = (init?.body as FormData).get("files") as File;
		return succeeded(file.name);
	};
	await act(async () => {
		current.enqueue([new File(["x"], "x.md")], null);
		await new Promise((resolve) => setTimeout(resolve, 200));
	});
	const id = current.items[0]!.id;
	assert.equal(current.items[0]!.status, "failed");
	await act(async () => {
		current.retry(id);
		await new Promise((resolve) => setTimeout(resolve, 250));
	});
	assert.equal(current.items[0]!.status, "done");
	await act(async () => {
		current.clearFinished();
	});
	assert.equal(current.items.length, 0);
});
