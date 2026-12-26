---
# SEGMENT 08 — ML worker: embeddings, OCR, speech

**Prompt id:** `08-ml-worker` · **Depends on:** 02, 07 · **Unblocks:** 15, 19
**Estimated work:** ~140k tokens · **Plan:** "Segment 08"

## Why

The memory bank's "find it by describing it" and the voice/photo inputs are local models.
They run in a **stateless worker** so they can be capped, idle-unloaded, and kept off the
ERP's cores. The host stays the only database writer.

## Proven already (do not re-litigate)

On 2026-11-01 I installed `@huggingface/transformers@4.3.2` in a scratch dir and ran
`Xenova/all-MiniLM-L6-v2` under **Electron 44.9.3 / Node 24.22**: 384-d embedding in
**4.7 ms**, 50-item batch at **1.9 ms/item**, RSS ≈200 MB. The N-API binaries load inside
Electron. Build on that; do not add a Python stack or a native rebuild.

## Your tasks

### 08.1 — the worker process and its client

**Create:** `src/server/waffle/ml/worker.ts` (the child process entry),
`src/server/waffle/ml/worker-client.ts`, `src/server/waffle/ml/jobs.ts`;
`tests/waffle-ml-client.test.ts`.

Protocol: newline-delimited JSON over a **unix socket** at `data/ml.sock`. Request
`{ id, op, payload }`, response `{ id, ok, result?, error? }`. Ops: `ping`, `embed`,
`ocr`, `transcribe`.

```ts
export type MlOp = "ping" | "embed" | "ocr" | "transcribe";
export function mlCall<T>(op: MlOp, payload: unknown, timeoutMs?: number): Promise<T>;
export function mlStatus(): Promise<{ running: boolean; models: string[]; rssMb: number }>;
export function stopMlWorkerForTest(): void;
export function enqueueMlJob(job: { kind: MlOp; ownerType: OwnerType; ownerId: string; payload?: unknown }): string;
export function runMlQueueOnce(now: Date): Promise<number>;
```

- Spawn with `spawn(process.execPath, [workerPath], { env, stdio })`; the same Node runtime
  as the server (Electron's Node in the AppImage, Node 26 on the host). Pass
  `WAFFLE_MODELS_DIR`, `WAFFLE_ML_DEVICE=cpu`, `TRANSFORMERS_OFFLINE=1` after provisioning.
- Unlink a stale socket on start; wait for `ping` before declaring ready; kill after 10
  minutes idle; respawn on the next call.
- `jobs.ts` owns `ml_jobs`: enqueue, claim one at a time, retry with attempts, and requeue
  an in-flight job after a restart (the row is the durable state).
- The worker **must not** import `src/server/waffle/db.ts` or anything that opens the DB.
  Lint will not catch this; check by eye.

### 08.2 — embeddings

**Create:** `src/server/waffle/embeddings.ts`, `src/server/waffle/ml/embed-worker.ts`;
`tests/waffle-embeddings.test.ts`.

```ts
export function embedOwner(ownerType: OwnerType, ownerId: string): Promise<void>;
export function searchSemantic(q: string, opts?: { types?: OwnerType[]; limit?: number }): Promise<Array<{ ownerType: OwnerType; ownerId: string; score: number }>>;
export function reindexEmbeddings(): Promise<number>;
```

- Model: `intfloat/multilingual-e5-small` (ONNX q8) via `pipeline("feature-extraction", …)`.
  Prefixes: `query: ` for searches, `passage: ` for stored text.
- Store `dim`, `vec` (Float32 BLOB), `text_hash`; skip when the hash is unchanged.
- Cosine over a preallocated `Float32Array` buffer; load vectors once per process, refresh
  on write.
- Text to embed: title + body + why (truncate to ~512 tokens); tasks use title + notes.
- A missing model (not provisioned) → `searchSemantic` returns `[]` and the status says
  `needsDownload`; never throw into a UI path.

### 08.3 — OCR and speech

**Create:** `src/server/waffle/ml/ocr-worker.ts`, `src/server/waffle/ml/asr-worker.ts`;
**modify** `src/server/waffle/media.ts`; `tests/waffle-ocr.test.ts`.

- OCR: `tesseract.js` with `langPath = data/models/tessdata` and `eng` only (the owner's
  academics are English; Bangla is speech-only). On success write `media.ocr_text` and call
  `indexRow` again for the owner. On failure set `ocr_state = "failed"` and keep the row
  usable.
- Speech: `pipeline("automatic-speech-recognition", "Xenova/whisper-base")`, multilingual
  (Bengali included). Input is a 16 kHz mono WAV path; write `media.transcript` and
  `duration_ms`, then re-index.
- A language/language-pack that is unavailable degrades to `unavailable` — never a network
  fetch at runtime.

### 08.4 — provisioning and status

**Create:** `src/server/waffle/ml/provision.ts`, `app/api/waffle/ml/status/route.ts`,
`app/api/waffle/ml/reindex/route.ts`; **replace the stub**
`components/settings/ml-section.tsx` (segment 06 created it; you own that file now — do not
edit `settings-dialog.tsx`); `tests/waffle-ml-status.test.ts`.

- `provision()` downloads the ONNX files and `eng.traineddata` into `data/models/` with a
  progress callback; it is the only code allowed to touch the network for models, and only
  when the owner presses the button.
- Status: `{ embed: "ready"|"missing", whisper: "ready"|"missing", ocr: "ready"|"missing", rssMb, model }`.
- Reindex: enqueue embeddings for every entry/task in pages; return the count.
- `ml-section.tsx`: three rows with state + a "Download models" button + the resource note
  ("runs on the E-cores, capped at 1.5 GB").

## Pitfalls

- `@huggingface/transformers` is ESM; the worker should be ESM (the repo is `"type":
  "module"`). Import it **inside** the worker, never in the Next server process.
- `env.cacheDir` must point at `data/models/hf`; `env.allowRemoteModels = false` once
  provisioned, so a query never reaches the network.
- `electron-builder.yml` needs `asarUnpack` for `node_modules/onnxruntime-node/**`,
  `node_modules/sharp/**`, `node_modules/@huggingface/tokenizers/**`. Do it in this segment.
- Do not run the model in the request path for OCR/transcribe; those are `ml_jobs`.
- Embedding at capture time may be synchronous-ish (a ~5 ms call) but must still be
  resilient: a worker failure logs and leaves the entry unembedded, never fails the save.
- Tests must fake the model. Do not download a model in CI/test. Provide a
  `WAFFLE_ML_FAKE=1` worker mode that returns deterministic vectors for a given text.

## Acceptance

- With the real models provisioned on this machine: a capture is embedded end-to-end;
  an image's OCR text is found by keyword search; a 3-second WAV transcribes.
- `ml/status` reports three ready states; `ml/reindex` counts.
- Full gates green.
