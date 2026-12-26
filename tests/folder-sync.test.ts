/**
 * Folder sync (owner, 2026-11-03) — the pure helpers and one real run
 * against a scratch HTTP stub standing in for the import route.
 *
 * Pinned: the subject is the first folder under the root; only parseable
 * formats are walked; hidden/node_modules dirs are skipped; an unchanged
 * file is skipped on the next run; a modified file imports again; the POST
 * carries one file with its relative path and subject.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";

const { createFolderSync, isSyncableFile, subjectForPath, walkFiles } = await import(
	"../electron/folder-sync.cjs"
);

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-folder-sync-"));
const root = path.join(scratch, "Uni");
fs.mkdirSync(path.join(root, "Bahasa Melayu"), { recursive: true });
fs.mkdirSync(path.join(root, ".hidden"), { recursive: true });
fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
fs.writeFileSync(path.join(root, "Bahasa Melayu", "Week 1.md"), "# Week 1\nSintaksis.");
fs.writeFileSync(path.join(root, "Bahasa Melayu", "notes.txt"), "nota");
fs.writeFileSync(path.join(root, ".hidden", "secret.md"), "hidden");
fs.writeFileSync(path.join(root, "node_modules", "dep.md"), "dep");
fs.writeFileSync(path.join(root, "diagram.png"), "png");

after(() => fs.rmSync(scratch, { recursive: true, force: true }));

it("names the subject from the first folder under the root", () => {
	assert.equal(subjectForPath("Bahasa Melayu/Week 1.pdf"), "Bahasa Melayu");
	assert.equal(subjectForPath("Sem 5/Bahasa Melayu/Week 1.pdf"), "Sem 5");
	assert.equal(subjectForPath("Loose notes.md"), "Unsorted");
});

it("walks only parseable files, skipping hidden and node_modules folders", () => {
	assert.equal(isSyncableFile("Bahasa Melayu/Week 1.pdf"), true);
	assert.equal(isSyncableFile("Week 1.pptx"), true);
	assert.equal(isSyncableFile("Week 1.docx"), true);
	assert.equal(isSyncableFile("diagram.png"), false);
	assert.equal(isSyncableFile(".hidden/secret.md"), false);
	assert.equal(isSyncableFile("node_modules/dep.md"), false);
	assert.deepEqual(walkFiles(root), ["Bahasa Melayu/notes.txt", "Bahasa Melayu/Week 1.md"]);
});

it("imports new files once, skips unchanged ones, and reimports a modified one", async () => {
	const requests: { body: string }[] = [];
	const server = http.createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			requests.push({ body: Buffer.concat(chunks).toString("utf8") });
			response.writeHead(200, { "content-type": "application/json" });
			response.end(
				JSON.stringify({
					results: [{ requestIndex: 0, filePath: "x", ok: true, outcome: "completed", stats: { nodes: 1 } }],
				}),
			);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert.ok(address !== null && typeof address === "object");
	const serverUrl = `http://127.0.0.1:${address.port}`;

	try {
		const sync = createFolderSync({
			directory: path.join(scratch, "state"),
			serverUrl,
			secret: "s".repeat(64),
		});
		sync.configure({ enabled: true, folder: root });

		const first = await sync.syncNow();
		assert.equal(first.lastRun?.imported, 2);
		assert.equal(first.lastRun?.failed, 0);
		assert.equal(requests.length, 2);
		assert.ok(requests[0]!.body.includes("Bahasa Melayu"), "the subject field carries the folder");
		assert.ok(requests[0]!.body.includes('name="paths"'), "the relative path travels with the file");
		assert.ok(
			requests.some((request) => request.body.includes("Week 1.md")),
			"each file keeps its relative name",
		);

		const second = await sync.syncNow();
		assert.equal(second.lastRun?.imported, 0);
		assert.equal(second.lastRun?.skipped, 2);
		assert.equal(requests.length, 2, "unchanged files make no request");

		fs.appendFileSync(path.join(root, "Bahasa Melayu", "notes.txt"), "\nmore");
		const third = await sync.syncNow();
		assert.equal(third.lastRun?.imported, 1);
		assert.equal(third.lastRun?.skipped, 1);
		assert.equal(requests.length, 3);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
