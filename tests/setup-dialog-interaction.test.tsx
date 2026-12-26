import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { SetupDialog } from "../components/setup-dialog.tsx";
import type { ModelCatalogEntry } from "../src/core/contracts/models.ts";
import type { AuthKeyStatus } from "../src/core/auth-keys.ts";

// As in render-update-banner: mount real React handlers against an isolated
// DOM. Fetch is wholly stubbed; PUTs are recorded, never escape the process.
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
});
Object.assign(dom.window, { innerWidth: 1280, innerHeight: 800 });
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const originalFetch = globalThis.fetch;
const model: ModelCatalogEntry = {
	id: "fixture-text",
	name: "Fixture text",
	provider: "openrouter",
	reasoning: false,
	input: ["text"],
	supportedLevels: ["off"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8192,
	maxTokens: 1024,
};
const deepseekFlash: ModelCatalogEntry = { ...model, id: "deepseek-flash", name: "DeepSeek Flash", provider: "deepseek", input: ["text", "image"] };
const deepseekPro: ModelCatalogEntry = { ...model, id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", provider: "deepseek" };

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let closed = 0;
let completed = 0;
let expectedCompleted = 0;

interface MountOptions {
	/** Key ids already present (GET /api/keys). */
	keys?: string[];
	/** The catalog's models (GET /api/models). */
	models?: ModelCatalogEntry[];
	/** Stored slot pins (GET /api/models slots). */
	slots?: { strong: { model: { provider: string; id: string } } | null; cheap: { model: { provider: string; id: string } } | null; vision: { model: { provider: string; id: string } } | null };
	catalogFails?: boolean;
	/** Status/error the PUT /api/keys/:envVar stub returns. */
	keyPut?: { status: number; error?: string };
	/** Status/error the PUT /api/settings/models stub returns. */
	modelsPut?: { status: number; error?: string };
}

let puts: { path: string; body: unknown }[] = [];
let savedKeys = new Set<string>();

async function mount(opts: MountOptions = {}) {
	closed = 0;
	completed = 0;
	expectedCompleted = 0;
	puts = [];
	savedKeys = new Set(opts.keys ?? []);
	const status = (id: string): AuthKeyStatus => ({
		id,
		info: null,
		present: savedKeys.has(id),
		masked: savedKeys.has(id) ? "…ab12 (64 chars)" : null,
		source: savedKeys.has(id) ? "file" : "none",
		shadowedByEnv: false,
	});
	globalThis.fetch = async (input, init) => {
		const method = init?.method ?? "GET";
		const path = new URL(String(input), "http://localhost").pathname;
		if (method === "GET") {
			if (path === "/api/keys") return Response.json({ providers: [], keys: ["DEEPSEEK_API_KEY", "TAVILY_API_KEY", "DEEPGRAM_API_KEY"].map(status) });
			// The wizard's stage gate reads the keys' presence off the catalog
			// response (setupStage) — the fixture mirrors the saved-key truth.
			assert.equal(path, "/api/models");
			if (opts.catalogFails) throw new Error("fixture catalog failure");
			return Response.json({
				providers: ["deepseek", "tavily", "deepgram"].map((id) => ({ id, keyPresent: savedKeys.has(`${id.toUpperCase()}_API_KEY`) })),
				models: opts.models ?? [],
				slots: opts.slots ?? { strong: null, cheap: null, vision: null },
			});
		}
		assert.equal(method, "PUT", "only GET/PUT ride the stub");
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		puts.push({ path, body });
		if (path.startsWith("/api/keys/")) {
			const envVar = decodeURIComponent(path.slice("/api/keys/".length));
			if (opts.keyPut && opts.keyPut.status !== 200) return Response.json({ error: opts.keyPut.error ?? "rejected" }, { status: opts.keyPut.status });
			savedKeys.add(envVar);
			return Response.json({ ok: true });
		}
		assert.equal(path, "/api/settings/models");
		if (opts.modelsPut && opts.modelsPut.status !== 200) return Response.json({ error: opts.modelsPut.error ?? "rejected" }, { status: opts.modelsPut.status });
		return Response.json({ ok: true });
	};
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	function Harness() {
		const [open, setOpen] = React.useState(true);
		return <SetupDialog open={open} onClose={() => { closed++; setOpen(false); }} onDone={() => { completed++; }} />;
	}
	// The dialog's mount effects fetch /api/keys and /api/models; the stub
	// resolves on microtasks, so act must flush them (and the follow-up
	// renders they trigger) before the test inspects the DOM. A macrotask
	// turn (setTimeout 0) drains the whole promise chain, not just one tick.
	// The mount-time auto-setup chain needs several turns (PUT, then
	// res.json(), then setState), so drain a few macrotask turns.
	await act(async () => {
		root!.render(<Harness />);
		for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
	});
}

function element(selector: string): HTMLElement {
	const node = document.querySelector<HTMLElement>(selector);
	assert.ok(node, `expected ${selector}`);
	return node;
}

async function event(target: HTMLElement, type: string) {
	await act(async () => {
		const dispatched = new dom.window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(dispatched, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, detail: 1 });
		target.dispatchEvent(dispatched);
		// Handlers may be async (save PUTs, auto-setup) — a macrotask turn
		// lets them finish and their state updates flush inside act.
		await new Promise((r) => setTimeout(r, 0));
	});
}

async function click(target: HTMLElement) {
	for (const type of ["pointerdown", "pointerup", "click"]) await event(target, type);
}

async function type(input: HTMLElement, value: string) {
	// The prototype setter bypasses React's per-instance value tracker, so
	// the synthetic events are treated as genuine changes. linkedom/React 19
	// does not fire React's onChange for synthetic input events (verified:
	// onChange never called, onInput called with e.target.value) — the
	// component listens on onInput, so the "input" event drives the state.
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
	await act(async () => {
		setter.call(input, value);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		await new Promise((r) => setTimeout(r, 0));
	});
}

async function escape() {
	await act(async () => {
		const key = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(key, { key: "Escape" });
		document.dispatchEvent(key);
	});
}

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = null;
	host?.remove();
	host = null;
	globalThis.fetch = originalFetch;
	assert.equal(completed, expectedCompleted, "opening or dismissing setup must not save models");
});

describe("Pinkmans Build wizard — guided first run", () => {
	it("opens at the DeepSeek step: title, step indicator, instructions, link, password input, no skip, no Brave", async () => {
		await mount();
		assert.ok(document.querySelector('[data-testid="setup-dialog"] h2')?.textContent === "Pinkmans Build Setup");
		assert.equal(element('[data-testid="setup-step-indicator"]').textContent, "Step 1 of 4");
		assert.ok(element('[data-testid="setup-wizard-deepseek"]').textContent?.includes("platform.deepseek.com"));
		const link = element('[data-testid="setup-wizard-link"]');
		assert.equal(link.getAttribute("href"), "https://platform.deepseek.com/api_keys");
		assert.equal(link.getAttribute("target"), "_blank");
		assert.equal(element('[data-testid="setup-wizard-key-input"]').getAttribute("type"), "password");
		assert.equal(document.querySelector('[data-testid="setup-wizard-skip"]'), null, "the required step offers no skip");
		assert.ok(!document.querySelector('[data-testid="setup-dialog"]')?.textContent?.includes("Brave"), "Brave is never mentioned");
		assert.equal(closed, 0);
	});

	it("saving the DeepSeek key PUTs /api/keys/DEEPSEEK_API_KEY with {value} and advances to Tavily", async () => {
		await mount();
		await type(element('[data-testid="setup-wizard-key-input"]'), "sk-test");
		await click(element('[data-testid="setup-wizard-save"]'));
		const put = puts.find((p) => p.path === "/api/keys/DEEPSEEK_API_KEY");
		assert.ok(put, "the key rides PUT /api/keys/:envVar");
		assert.deepEqual(put!.body, { value: "sk-test" });
		assert.equal(element('[data-testid="setup-step-indicator"]').textContent, "Step 2 of 4");
		assert.equal(element('[data-testid="setup-wizard-link"]').getAttribute("href"), "https://app.tavily.com");
		assert.ok(element('[data-testid="setup-wizard-tavily"]').textContent?.includes("tvly-"));
		assert.ok(document.querySelector('[data-testid="setup-wizard-skip"]'), "Tavily is skippable");
	});

	it("a rejected key save shows the API error inline and stays on the step", async () => {
		await mount({ keyPut: { status: 400, error: "Expected 20+ characters" } });
		await type(element('[data-testid="setup-wizard-key-input"]'), "short");
		await click(element('[data-testid="setup-wizard-save"]'));
		assert.ok(element('[data-testid="setup-wizard-error"]').textContent?.includes("Expected 20+ characters"));
		assert.ok(document.querySelector('[data-testid="setup-wizard-deepseek"]'), "still on the DeepSeek step");
	});

	it("skipping Tavily and Deepgram runs the automatic model setup and lands on the summary", async () => {
		await mount({ keys: ["DEEPSEEK_API_KEY"], models: [deepseekFlash, deepseekPro] });
		await click(element('[data-testid="setup-wizard-skip"]'));
		assert.equal(element('[data-testid="setup-step-indicator"]').textContent, "Step 3 of 4");
		assert.equal(element('[data-testid="setup-wizard-link"]').getAttribute("href"), "https://console.deepgram.com");
		assert.ok(!document.querySelector('[data-testid="setup-dialog"]')?.textContent?.includes("Brave"));
		await click(element('[data-testid="setup-wizard-skip"]'));
		// The model step auto-runs: PUT /api/settings/models with deepseek-flash in all three slots.
		const put = puts.find((p) => p.path === "/api/settings/models");
		assert.ok(put, "auto model setup PUTs the models section");
		assert.deepEqual(put!.body, {
			strong: { model: { provider: "deepseek", id: "deepseek-flash" } },
			cheap: { model: { provider: "deepseek", id: "deepseek-flash" } },
			vision: { model: { provider: "deepseek", id: "deepseek-flash" } },
		});
		assert.ok(element('[data-testid="setup-wizard-done"]').textContent?.includes("You’re all set!"));
		await click(element('[data-testid="setup-start-learning"]'));
		expectedCompleted = 1;
		assert.equal(completed, 1, "Start learning Arabic closes via onDone");
	});

	it("auto model setup falls back to the first DeepSeek model when deepseek-flash is absent", async () => {
		await mount({ keys: ["DEEPSEEK_API_KEY", "TAVILY_API_KEY", "DEEPGRAM_API_KEY"], models: [deepseekPro] });
		const put = puts.find((p) => p.path === "/api/settings/models");
		assert.ok(put, "auto model setup runs with every key present");
		assert.deepEqual(put!.body, {
			strong: { model: { provider: "deepseek", id: "deepseek-v4-pro" } },
			cheap: { model: { provider: "deepseek", id: "deepseek-v4-pro" } },
			vision: { model: { provider: "deepseek", id: "deepseek-v4-pro" } },
		});
	});

	it("a failed auto setup shows the error and Choose models manually switches to the pickers", async () => {
		await mount({ keys: ["DEEPSEEK_API_KEY", "TAVILY_API_KEY", "DEEPGRAM_API_KEY"], models: [deepseekFlash], modelsPut: { status: 500, error: "Save failed" } });
		assert.ok(element('[data-testid="setup-auto-error"]').textContent?.includes("Save failed"));
		await click(element('[data-testid="setup-choose-manual"]'));
		assert.ok(document.querySelector('[data-testid="setup-stage-pickers"]'), "the pickers stage stays reachable");
	});

	it("no DeepSeek models in the catalog is a clear error, not a dead end", async () => {
		await mount({ keys: ["DEEPSEEK_API_KEY", "TAVILY_API_KEY", "DEEPGRAM_API_KEY"], models: [] });
		assert.ok(element('[data-testid="setup-auto-error"]').textContent?.includes("No DeepSeek models"));
		assert.ok(document.querySelector('[data-testid="setup-choose-manual"]'));
	});

	it("a saved DeepSeek key resumes the wizard at the first missing key, not the DeepSeek step", async () => {
		await mount({ keys: ["DEEPSEEK_API_KEY"] });
		assert.equal(element('[data-testid="setup-step-indicator"]').textContent, "Step 2 of 4");
		assert.equal(document.querySelector('[data-testid="setup-wizard-deepseek"]'), null);
	});

	it("a saved key shows as saved and offers Continue/Change instead of forcing a re-paste", async () => {
		await mount({ keys: ["DEEPSEEK_API_KEY", "TAVILY_API_KEY", "DEEPGRAM_API_KEY"], models: [deepseekFlash] });
		// Auto setup succeeds → the done summary; Change on the DeepSeek row re-shows its step…
		await click(element('[data-testid="setup-wizard-change-deepseek"]'));
		// …with the saved banner (no forced re-paste input until "Change" is pressed again).
		assert.ok(document.querySelector('[data-testid="setup-wizard-saved"]'));
		assert.equal(document.querySelector('[data-testid="setup-wizard-key-input"]'), null, "no paste field forced on a saved key");
		await click(element('[data-testid="setup-wizard-change"]'));
		assert.ok(document.querySelector('[data-testid="setup-wizard-key-input"]'), "Change reveals the paste field");
		await type(element('[data-testid="setup-wizard-key-input"]'), "sk-rotated");
		await click(element('[data-testid="setup-wizard-save"]'));
		assert.deepEqual(puts.find((p) => p.path === "/api/keys/DEEPSEEK_API_KEY")!.body, { value: "sk-rotated" });
		// The override clears after the save — back on the summary, still no models write.
		assert.ok(document.querySelector('[data-testid="setup-wizard-done"]'));
		assert.equal(puts.filter((p) => p.path === "/api/settings/models").length, 1, "the auto-setup ran exactly once");
	});
});

describe("setup polish interactions", () => {
	it("fully configured apps keep the pickers stage with its guidance", async () => {
		await mount({
			keys: ["DEEPSEEK_API_KEY", "TAVILY_API_KEY", "DEEPGRAM_API_KEY"],
			models: [model],
			slots: { strong: { model: { provider: "openrouter", id: "fixture-text" } }, cheap: null, vision: null },
		});
		assert.equal(element('[data-testid="setup-stage-pickers"] > p').textContent, "Pick the model for each tier. All three are required before chats can start.");
	});

	it("model and thinking dropdowns keep outside-click dismissal", async () => {
		await mount({
			keys: ["DEEPSEEK_API_KEY", "TAVILY_API_KEY", "DEEPGRAM_API_KEY"],
			models: [model],
			slots: { strong: { model: { provider: "openrouter", id: "fixture-text" } }, cheap: null, vision: null },
		});
		await click(element('[data-testid="setup-trigger-strong"]'));
		await click(element('[data-testid="setup-dialog"] h2'));
		assert.equal(document.querySelector('[data-testid="setup-menu-strong"]'), null);
		assert.equal(closed, 0);
		await click(element('[data-testid="setup-trigger-strong"]'));
		await click(element('[data-testid="model-option-fixture-text"]'));
		await click(element('[data-testid="setup-thinking-strong"]'));
		assert.ok(document.querySelector('[data-testid="setup-thinking-menu-strong"]'));
		await click(element('[data-testid="setup-dialog"] h2'));
		assert.equal(document.querySelector('[data-testid="setup-thinking-menu-strong"]'), null);
		assert.equal(closed, 0);
	});

	it("the empty vision list gives the approved next action without an em dash", async () => {
		await mount({
			keys: ["DEEPSEEK_API_KEY", "TAVILY_API_KEY", "DEEPGRAM_API_KEY"],
			models: [model],
			slots: { strong: { model: { provider: "openrouter", id: "fixture-text" } }, cheap: null, vision: null },
		});
		await click(element('[data-testid="setup-trigger-vision"]'));
		assert.ok(element('[data-testid="setup-menu-vision"]').textContent?.includes("No image-capable models. Add a provider key with access to a vision model."));
	});

	it("Escape closes setup", async () => {
		await mount();
		await escape();
		assert.equal(closed, 1);
		assert.equal(document.querySelector('[data-testid="setup-dialog"]'), null);
	});

	it("a genuine backdrop click closes setup", async () => {
		await mount();
		await click(element('[data-testid="setup-backdrop"]'));
		assert.equal(closed, 1);
		assert.equal(document.querySelector('[data-testid="setup-dialog"]'), null);
	});

	it("inside press followed by backdrop release and ancestor click does not dismiss setup", async () => {
		await mount();
		await event(element('[data-testid="setup-dialog"] h2'), "pointerdown");
		await event(element('[data-testid="setup-backdrop"]'), "pointerup");
		await event(element('[data-testid="setup-backdrop"]'), "click");
		assert.equal(closed, 0);
		assert.ok(document.querySelector('[data-testid="setup-dialog"]'));
	});

	it("catalog failure uses the approved two-sentence error", async () => {
		await mount({ catalogFails: true });
		assert.ok(element('[data-testid="setup-dialog"]').textContent?.includes("Model catalog could not be loaded. Check the connection and retry."));
	});
});