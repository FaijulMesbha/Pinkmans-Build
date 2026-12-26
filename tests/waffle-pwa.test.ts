/**
 * Segment 27 · task 27.2 — the installable web app.
 *
 * The manifest is static in public/, the icons are committed PNGs, and the
 * layout module carries the viewport/metadata exports. Everything here is
 * read straight off disk and off the module's SOURCE TEXT (importing the
 * layout would pull the whole server barrel into a test for three lines of
 * metadata — the brief says read the file).
 *
 * Pinned hard, because the next agent must not "fix" them: the required
 * manifest keys, the icons' real pixel sizes (from the PNG IHDR header, not
 * the filename), the viewport-fit cover the safe-area CSS depends on, and
 * the NO-SERVICE-WORKER law (design §5.1 — the host is the truth; a cached
 * API is a lie; the offline path is the outbox).
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const manifestPath = path.join(root, "public", "manifest.webmanifest");

function pngSize(file: string): { width: number; height: number } {
	// PNG: 8-byte signature, then the IHDR chunk — length(4) type(4)
	// width(4, big-endian) height(4).
	const buffer = readFileSync(file);
	assert.equal(
		buffer.subarray(0, 8).toString("hex"),
		"89504e470d0a1a0a",
		`${path.basename(file)} is a PNG`,
	);
	assert.equal(buffer.subarray(12, 16).toString("ascii"), "IHDR");
	return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

describe("the web manifest", () => {
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;

	it("carries every key the install prompt needs", () => {
		assert.equal(manifest.name, "LearnHarness Waffle");
		assert.equal(manifest.short_name, "Waffle");
		assert.equal(manifest.id, "/");
		assert.equal(manifest.start_url, "/");
		assert.equal(manifest.scope, "/");
		assert.equal(manifest.display, "standalone");
		assert.equal(manifest.orientation, "any");
		assert.equal(manifest.lang, "en");
	});

	it("uses the design's dark surface tokens — no invented colour", () => {
		// app/globals.css: `--background: #000000` (main surface; the one
		// colour a splash screen and an OS chrome bar may take).
		assert.equal(manifest.background_color, "#000000");
		assert.equal(manifest.theme_color, "#000000");
	});

	it("names the 192, the 512 and the maskable 512, all existing on disk", () => {
		const icons = manifest.icons as { src: string; sizes: string; purpose?: string }[];
		assert.equal(icons.length, 3);
		assert.deepEqual(
			icons.map((icon) => icon.sizes),
			["192x192", "512x512", "512x512"],
		);
		assert.equal(icons[2]?.purpose, "maskable");
		for (const icon of icons) {
			const file = path.join(root, "public", icon.src);
			assert.ok(existsSync(file), `${icon.src} exists`);
		}
	});
});

describe("the PWA icons", () => {
	it("are real PNGs at their named sizes", () => {
		assert.deepEqual(pngSize(path.join(root, "public/icons/icon-192.png")), { width: 192, height: 192 });
		assert.deepEqual(pngSize(path.join(root, "public/icons/icon-512.png")), { width: 512, height: 512 });
		assert.deepEqual(pngSize(path.join(root, "public/icons/icon-maskable-512.png")), {
			width: 512,
			height: 512,
		});
	});

	it("come from the one artwork — make-icons.mjs writes them beside the desktop set", () => {
		const script = readFileSync(path.join(root, "scripts", "make-icons.mjs"), "utf8");
		for (const name of ["icon-192.png", "icon-512.png", "icon-maskable-512.png"]) {
			assert.ok(script.includes(name), `make-icons.mjs writes ${name}`);
		}
		assert.ok(script.includes("0.6"), "the maskable render keeps ≥20% padding (content at 60%)");
	});
});

describe("the layout module", () => {
	const source = readFileSync(path.join(root, "app", "layout.tsx"), "utf8");

	it("exports viewport with device-width, initial-scale 1 and viewport-fit cover", () => {
		assert.ok(/export const viewport: Viewport = \{/s.test(source), "the static viewport export");
		assert.ok(source.includes('width: "device-width"'));
		assert.ok(source.includes("initialScale: 1"));
		assert.ok(source.includes('viewportFit: "cover"'), "the safe-area insets need a covered viewport");
	});

	it("wires the manifest and the Apple web-app meta", () => {
		assert.ok(source.includes('manifest: "/manifest.webmanifest"'));
		assert.ok(/appleWebApp:\s*\{[\s\S]*?capable:\s*true[\s\S]*?statusBarStyle:\s*"black-translucent"[\s\S]*?title:\s*"Waffle"/s.test(source));
	});

	it("records the no-service-worker law where the next agent will read it", () => {
		// Comment text wraps with `// ` markers; strip them and collapse
		// whitespace before matching (layout.tsx has no `//` inside strings).
		const flat = source.replace(/\/\//g, " ").replace(/\s+/g, " ");
		assert.ok(
			flat.includes("NO SERVICE WORKER"),
			"the comment in layout.tsx is the law's home",
		);
		assert.ok(
			flat.includes("The offline path is the client outbox"),
			"the comment names the real offline path",
		);
	});

	it("the served tree ships no service worker", () => {
		const files = readdirSync(path.join(root, "public")).map((file) => file.toLowerCase());
		const offenders = files.filter((file) => /^sw\.js$|^service-worker|^workbox-/.test(file));
		assert.deepEqual(offenders, [], "public/ must not ship a service worker or workbox runtime");
		assert.ok(!/navigator\.serviceWorker/.test(source));
	});
});
