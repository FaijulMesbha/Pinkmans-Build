/**
 * TEST ISOLATION — imported FIRST, for its side effects only.
 *
 * ES module evaluation is depth-first in declaration order, so importing this
 * before any `src/` module means `config.ts` sees the isolated auth path when
 * it binds `AUTH_FILE` (see config.ts: "set before the first import").
 *
 * Why it exists: the catalog pins in model-catalog.test.ts assume a store with
 * no provider credentials. On a machine where the app is actually used, a key
 * added in Settings → Providers writes the real `auth.json`, `keyPresent`
 * becomes true, and those pins go red for a purely environmental reason.
 * Pointing the auth seam at a throwaway file keeps the pin about the catalog.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-auth-iso-"));
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
