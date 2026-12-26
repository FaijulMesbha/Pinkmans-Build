# Segment 08 — ML worker

status: done
commits: 72ec28c, a985ad9, 9f37e74, 35505e6
gates: tsc=0 eslint=0 tests=35/35
evidence: NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/waffle-ml-client.test.ts tests/waffle-embeddings.test.ts tests/waffle-ocr.test.ts tests/waffle-ml-status.test.ts -> 35/35; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0; 05 regression (waffle-entries + waffle-entries-route + waffle-capture-api) -> 42/42; 07 media files re-run green.

## Tasks

- [x] 08.1 Worker process + client
- [x] 08.2 Embeddings
- [x] 08.3 OCR + speech
- [x] 08.4 Provisioning + status routes

## Notes
- 08.1: `ml/protocol.ts` (wire shapes + socket path + timeouts),
  `ml/model-files.ts` (the ONE "is it provisioned" check: marker files under
  `data/models`), `ml/fake.ts` (`WAFFLE_ML_FAKE=1` deterministic vectors),
  `ml/queue.ts` (the durable `ml_jobs` SQL half), `ml/jobs.ts` (runner +
  public `enqueueMlJob`/`runMlQueueOnce`), `ml/worker.ts` (child entry),
  `ml/worker-client.ts` (spawn/singleton/timeout/idle/reap).
- The worker spawns via `process.execPath`; the AppImage gets
  `ELECTRON_RUN_AS_NODE=1`. `WAFFLE_ML_WORKER` overrides the entry path (tests
  use `tests/fixtures/fake-ml-worker.mjs`).
- `WAFFLE_ML_NO_AUTOTICK=1` (and any `NODE_ENV=test`) disables the
  self-driven queue. Production: the queue kicks ~250 ms after an enqueue
  and drains every 5 s; both timers are unref'd and process-wide. A future
  host scheduler can own the tick by setting the env and calling
  `runMlQueueOnce`.
- **08.2:** `src/server/waffle/embeddings.ts` (passage/query prefixes,
  sha256 hash skip, Float32 BLOB, one preallocated vector cache on
  globalThis refreshed by a write generation, brute-force cosine,
  `reindexEmbeddings` paged at 200) and `ml/embed-worker.ts`
  (`intfloat/multilingual-e5-small`, dtype q8, `allowRemoteModels=false`).
  `searchSemantic` returns [] when the embed marker is missing (no worker
  spawn); `embedOwner` throws so the queue can retry.
- **Authorised ownership exception (conductor-approved):** `entries.ts`
  (05's file) now queues `embed` jobs for the new entry and its task AFTER
  the idempotent transaction, wrapped so a queue failure never fails the
  save. This is the ONLY change to 05's file; `tests/waffle-entries.test.ts`
  + `waffle-entries-route.test.ts` + `waffle-capture-api.test.ts` re-run
  green (42/42).
- **08.3:** `ml/ocr-worker.ts` (tesseract.js, `eng` only, `langPath` =
  `data/models/tessdata`, missing pack → `unavailable` BEFORE tesseract is
  imported — no network), `ml/asr-worker.ts` (whisper-base q8; decodes the
  browser's 16 kHz mono PCM16 RIFF/WAVE itself — no ffmpeg; missing model →
  `unavailable`). `media.ts` now queues `ocr`/`transcribe` jobs on attach,
  exposes `setMediaMlState` / `applyMediaOcrResult` / `applyMediaTranscript`
  / `applyMediaUnavailable` / `findPendingMedia`, and re-indexes the owner
  WITH the OCR/transcript words in `search_index.extra`.
  `ocr_state` vocabulary: pending|running|done|failed|unavailable.
- **08.4:** `ml/provision.ts` (the only host module allowed to fetch models;
  the HF downloads run in `ml/provision-worker.ts` inside the worker,
  tesseract's `eng.traineddata.gz` is a plain host fetch; per-artifact
  `.ready` markers are written only after success, so a failure resumes) plus
  `app/api/waffle/ml/{status,reindex,provision}/route.ts`. `provision` route
  is an addition to the plan's two routes (still inside this segment's
  `app/api/waffle/ml/**` glob) because the settings button needs an endpoint.
  `components/settings/ml-section.tsx` now renders the three states, the
  "Download models" button and the E-cores / 1.5 GB note.
- **Worker packaging (for segment 17):** `ml/worker.ts` is deliberately not
  imported by any Next module, so `next build` does not trace or bundle it.
  The standalone server must copy `src/server/waffle/ml/*.ts` (or a compiled
  worker) into the payload; `worker-client.ts` looks for `worker.ts`/`worker.js`
  beside itself, then `<cwd>/src/server/waffle/ml/`, and honours
  `WAFFLE_ML_WORKER`. `electron-builder.yml` now has the `asarUnpack` entries
  for `onnxruntime-node`, `sharp`, `@huggingface/tokenizers`.
- **Fake-mode conventions for later tests:** `WAFFLE_ML_FAKE=1` makes the
  worker deterministic — `embed` is a unit vector seeded by the sha256 of the
  text with `query: `/`passage: ` stripped (so the same words score cosine 1);
  OCR returns `fake ocr <basename>`; transcription returns
  `fake transcript <basename>` with `durationMs: 3000`;
  `WAFFLE_ML_FAKE_FAIL_OCR=1` / `..._FAIL_ASR=1` force the failure path.
  `WAFFLE_ML_NO_AUTOTICK=1` (and any `NODE_ENV=test`) disables the queue tick.
- **A future schema migration should add `ml_jobs.payload`;** the public
  `enqueueMlJob` signature already carries it (the model_state side-table is
  the no-DDL answer for this wave — WAVE:DEVIATION id 22).
- **How to demonstrate the acceptance:** in fake mode, `createEntry` +
  `runMlQueueOnce` stores a vector and `searchSemantic` finds it; `addMedia`
  (image) + `runMlQueueOnce` writes `ocr_text` and `searchKeyword` finds the
  entry; `addMedia` (3 s 16 kHz WAV) + `runMlQueueOnce` writes
  `transcript`/`durationMs`. With real models: press "Download models" in
  Settings → ML once (the only network path), then the same calls use
  e5-small / tesseract eng / whisper-base. The full loop is pinned in
  `tests/waffle-embeddings.test.ts`, `tests/waffle-ocr.test.ts` and
  `tests/waffle-ml-status.test.ts`.
- **Real-model acceptance is deferred to the owner's button press:** the
  segment evidence below is the hermetic `WAFFLE_ML_FAKE=1` path. Provisioning
  (≈250 MB) is only allowed when the owner presses "Download models"; the
  worktree had no `data/models`. The fake path exercises the identical code
  except the model itself.
- **Known duplication:** `media.ts` re-indexes the owner by mirroring the
  composition in 05's private `indexEntry` and 09's private `indexTask`
  (kind/collection/tags; project/section/labels). `search-index.ts` is not
  mine to extend. A future refactor should export one compose helper there
  and delete the copy; `rebuildSearchIndex()` (05) does NOT include media
  text, so a full rebuild drops OCR words until the next OCR/reindex.

## Blocked
(nothing)

## Deviations

<!-- WAVE:DEVIATION
id: 22
decision: `ml_jobs` has no payload column in the v1 schema, so `enqueueMlJob`'s optional payload is persisted in the generic `model_state` table under `ml_job_payload:<jobId>` and deleted when the job reaches a terminal state.
reasoning: The plan's signature carries a payload, but design §7.2's `ml_jobs` row does not, and `migrations.ts` is owned by segment 02 (not named by segment 08's task list) — a schema change would mean editing a file this segment may not touch. `model_state` is the existing generic key/value store, so the queue stays durable without DDL. A future migration should add `ml_jobs.payload`; the public `enqueueMlJob` signature already carries it.
when: 2026-11-01
-->
