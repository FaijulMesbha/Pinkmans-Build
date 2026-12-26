---
# SEGMENT 07 — Media: storage, upload, attach

**Prompt id:** `07-media` · **Depends on:** 05, 06 · **Unblocks:** 08
**Estimated work:** ~50k tokens · **Plan:** "Segment 07"

## Why

Photos are the memory bank's second input: a whiteboard, a page, a screenshot. The bytes
live on the host, never leave it, and become searchable text in segment 08.

## Your tasks

### 07.1 — media store

**Create:** `src/server/waffle/media.ts`, `tests/waffle-media.test.ts`.

```ts
export function addMedia(ownerType: "entry" | "task", ownerId: string, file: { bytes: Uint8Array; mime: string; filename: string }): MediaRow;
export function listMedia(ownerType: "entry" | "task", ownerId: string): MediaRow[];
export function deleteMedia(id: string): void;
export function mediaFilePath(id: string): string;
```

- Path: `data/media/<yyyy>/<mm>/<id>.<ext>`; extension derived from the **mime allowlist**,
  never from the uploaded filename.
- Allowlist: `image/jpeg`, `image/png`, `image/webp`, `audio/wav`, `audio/webm`.
  Anything else → 415 at the route.
- Size cap 20 MB → 413 at the route.
- Insert the `media` row in one transaction with the file write; on write failure, no row.
- `deleteMedia` removes row and file (tolerate a missing file).
- Owner existence is validated (`entry` or `task` must exist); unknown owner → error.

### 07.2 — upload/serve routes and attach UI

**Create:** `app/api/waffle/media/route.ts`, `app/api/waffle/media/[id]/route.ts`,
`components/waffle/media-strip.tsx`; **modify** `components/waffle/entry-drawer.tsx`,
`components/waffle/capture-dialog.tsx`; `tests/waffle-media-route.test.ts`.

- `POST /api/waffle/media` — `multipart/form-data` with `ownerType`, `ownerId`, `file`.
  Node runtime (`export const runtime = "nodejs"`). Returns the `MediaRow`.
- `GET /api/waffle/media/[id]` — streams the file with its stored content type and
  `Cache-Control: private, max-age=31536000, immutable` (the id is content-addressed
  enough: it never changes). Support `?download=1` with `Content-Disposition`.
- The browser downscales images to ≤2048 px and re-encodes to JPEG (`canvas.toBlob`),
  before upload. **No `sharp`, no server-side image processing.**
- `media-strip.tsx` shows thumbnails, a remove button, and the OCR text fold once segment 08
  fills it.
- Audio: record in the browser at 16 kHz mono and encode WAV in JS (segment 19 reuses the
  same encoder for the APK). No `ffmpeg` on the host.

## Pitfalls

- `request.formData()` on a 20 MB upload is fine; do not buffer through `text()`.
- Path traversal: build the file path from the row id, never from user input.
- The route must work over the remote door: no desktop-only assumptions, no absolute URL
  assumptions.
- Tests use a temp `LH_DATA_DIR`; write real bytes and assert the file exists and the row's
  `bytes` matches.
- The media row is inserted before OCR exists; `ocr_state` defaults to `pending`.

## Acceptance

- Upload an image to an entry, restart the server, and the drawer still renders it.
- A 21 MB upload is rejected; a `.gif` is rejected; a `.png` is stored as `png`.
- Full gates green.
