/**
 * A successfully transcribed silent clip stores `no_speech`, not
 * `unavailable`: the provider ran and found no words, so the drawer must not
 * tell the owner to add a Deepgram key.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-no-speech-"));
process.env.LH_DATA_DIR = DATA_DIR;
process.env.LH_AUTH_FILE = path.join(DATA_DIR, "auth.json");

let media: typeof import("../src/server/waffle/media.ts");
let createEntry: typeof import("../src/server/waffle/entries.ts").createEntry;

before(async () => {
	media = await import("../src/server/waffle/media.ts");
	createEntry = (await import("../src/server/waffle/entries.ts")).createEntry;
});

after(() => {
	void import("../src/server/waffle/db.ts").then((db) => db.resetWaffleDbForTest());
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe("applyMediaTranscript", () => {
	it("an empty transcript is no_speech; words are done", () => {
		const entryId = createEntry({ text: "silent memo", idempotencyKey: "no-speech-1" }).entry.id;
		const clip = media.addMedia("entry", entryId, {
			filename: "clip.wav",
			mime: "audio/wav",
			bytes: Buffer.from("RIFF0000WAVEfmt "),
		});
		assert.equal(media.applyMediaTranscript(clip.id, "   ", 1200).ocrState, "no_speech");
		assert.equal(media.applyMediaTranscript(clip.id, "hello", 1200).ocrState, "done");
	});
});
