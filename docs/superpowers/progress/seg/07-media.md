# Segment 07 — Media

status: done
commits: 4335c9b, b2e2748
gates: tsc=0 eslint=0 tests=59/59
evidence: NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/waffle-media.test.ts tests/waffle-media-route.test.ts tests/waffle-media-ui.test.ts tests/capture-dialog.test.tsx tests/inbox-list.test.tsx -> 59/59; tsc --noEmit -> 0; eslint . -> 0. Acceptance is pinned in waffle-media-route.test.ts ("a photo attached to an entry survives a restart": POST, reset the DB handle, GET the list, GET the bytes) and waffle-media-ui.test.ts (the drawer renders the fetched rows).

## Tasks

- [x] 07.1 Media store
- [x] 07.2 Upload/serve routes + attach UI

## Notes

- **Barrel appends (merge=union):** `src/server/index.ts` ends with `export * from "./waffle/media.ts";` (appended after reminders). `src/core/index.ts` was NOT touched — `EntryMedia`, `MediaKind` and `OwnerType` were already exported by segment 06's block, and `MediaRow = EntryMedia` lives in media.ts, so app/ gets it through `@/src/server`.
- **07.1 surface:** `addMedia(ownerType, ownerId, file)`, `listMedia`, `deleteMedia`, `mediaFilePath(id)`, plus additive `getMedia(id): MediaRow | null` (the serve route needs the stored mime without re-reading the row) and `MEDIA_MAX_BYTES`, `MEDIA_MIME_EXTENSIONS`, `MediaTypeError` (415), `MediaSizeError` (413). Owner validation reuses `WaffleNotFoundError` (404); allowlist/size are enforced in the STORE, so direct callers get the same refusals as the route.
- **Stored `path` is media-relative** (`2026/11/<id>.png`), not absolute: the DB stays portable across an `LH_DATA_DIR` move / backup restore, and `mediaFilePath(id)` is the one join. Extension comes only from the mime allowlist (jpg/png/webp/wav/webm); the uploaded filename is ignored entirely.
- **Atomicity:** the file write + `media` row + `activity(media.added)` run under a SAVEPOINT (`atomically`), so the route's `applyIdempotent` transaction can wrap it; on any failure the just-written bytes are removed. `deleteMedia` removes row then bytes (missing file tolerated) and is 404 for an unknown id. Both mutations emit `waffle-changed`.
- **07.2 routes:** `POST /api/waffle/media` (multipart `ownerType`/`ownerId`/`file`, nodejs runtime, optional `Idempotency-Key` → `applyIdempotent`, so a retried upload writes one row/file); `GET /api/waffle/media/[id]` (stored content type, `Cache-Control: private, max-age=31536000, immutable`, `?download=1` attachment; path comes from the row, never the URL); `DELETE /api/waffle/media/[id]`; `GET /api/waffle/media?ownerType&ownerId` (the drawer's read — see the deviation below).
- **07.2 browser side:** `components/waffle/media-strip.tsx` exports `downscaleSize` (≤2048 px arithmetic), `encodeWavPcm16` (44-byte RIFF, 16 kHz mono PCM16 — segment 19 reuses this layout), `mediaUrl`/`mediaDownloadUrl`, and the strip itself (thumbnails, `<audio>`, OCR text fold once segment 08 fills it, pending mark, remove button). `capture-dialog.tsx` now enables photo + mic: photos go through `createImageBitmap` → canvas → `canvas.toBlob("image/jpeg")` before upload; voice records through the EXISTING `public/worklets/pcm-capture.js` worklet at 16 kHz and `encodeWavPcm16` wraps the chunks (no `ffmpeg`, no `sharp`). Both are STAGED and uploaded after the save produces an entry id (design §8.1: attachments follow the words). If the save only reached the outbox, the dialog says the attachment was not kept — the outbox carries words, not bytes.
- **Drawer:** `entry-drawer.tsx` gained `media?: readonly EntryMedia[]` plus a refetch of `GET /api/waffle/media?ownerType=entry&ownerId=...` whenever it opens on an entry, which is what makes a pre-restart photo appear again; remove is optimistic and repaired by the next refetch. No other segment 06 file was changed, so inbox-list keeps rendering with the default empty list.
- **`tests/capture-dialog.test.tsx` was edited (06's file, not in the 07 matrix):** segment 06 pinned `capture-photo`/`capture-mic` as `disabled` with titles saying "arrives in segment 07/08". This segment is what enables them, so the single test was updated to assert the working controls and the hidden file input. Nothing else in that file changed. Flagged for the conductor because the ownership matrix does not list it.
- **For segment 08:** `media.ts` inserts `ocr_state='pending'` and leaves `ocr_text`/`transcript` NULL; `getMedia`, `listMedia`, `mediaFilePath` are the read surface. The `media` row is written before OCR exists (design §8.3).
- **For segment 10/19:** `prepareImageFile` and `uploadMediaFile` are exported from `capture-dialog.tsx`; `encodeWavPcm16` from `media-strip.tsx`.
- Full-suite note: only the three `tests/waffle-media*.test.ts` files plus the two affected 06 component tests were run (the wave merge runs the whole suite).

## Blocked
(nothing)

## Deviations

<!-- WAVE:DEVIATION
id: 19
decision: Added GET /api/waffle/media?ownerType&ownerId (list one owner's attachments) and made the entry drawer refetch it on open.
reasoning: Design §13's media surface lists only POST /entries/:id/media and DELETE /media/:id, but brief 07.2 moves upload to POST /api/waffle/media and the acceptance requires the drawer to still render a photo after a restart. The drawer (a component) may not import src/server, so without a read route the rows could never reach it; listMedia would otherwise be unreachable dead code.
when: 2026-11-01
-->
