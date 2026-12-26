/**
 * Message ids over a plain-HTTP origin (owner report, 2026-11-09): a phone
 * loads the host at `http://<tailnet-ip>:3081`, where `crypto.randomUUID`
 * does not exist, so `newMessageId` threw inside the session model's
 * optimistic append and Submit silently did nothing (no POST, no error).
 *
 * Pin: the id is minted with `getRandomValues` there, and stays unique.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { newMessageId, newUserMessage } from "../src/core/native-messages.ts";

const realCrypto = globalThis.crypto;

afterEach(() => {
	Object.defineProperty(globalThis, "crypto", { value: realCrypto, configurable: true, writable: true });
});

/** A browser crypto with no randomUUID — what plain http:// gives you. */
function installInsecureCrypto(): void {
	let calls = 0;
	Object.defineProperty(globalThis, "crypto", {
		value: {
			getRandomValues: (buffer: Uint8Array) => {
				calls += 1;
				for (let index = 0; index < buffer.length; index += 1) buffer[index] = (index + calls) & 0xff;
				return buffer;
			},
		},
		configurable: true,
		writable: true,
	});
}

describe("message ids survive an insecure context", () => {
	it("mints an id when randomUUID is missing", () => {
		installInsecureCrypto();
		const id = newMessageId();
		assert.match(id, /^msg_[0-9a-z]+_[0-9a-f]{8}$/);
		assert.equal(typeof newUserMessage("hello").id, "string");
	});

	it("does not collide across rapid calls", () => {
		installInsecureCrypto();
		const ids = Array.from({ length: 20 }, () => newMessageId());
		assert.equal(new Set(ids).size, ids.length);
	});
});
