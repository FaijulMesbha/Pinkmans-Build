---
# SEGMENT 24 — Language-aware teaching and quizzes

**Prompt id:** `24-language-teaching` · **Depends on:** 23 · **Unblocks:** 25
**Estimated work:** ~70k tokens · **Plan:** the language addendum §L7

## Why

The models can teach and quiz in Arabic or Malay, but nothing in the app asks them to. The
teacher and practice prompts have no language directive, sessions carry no target language,
and a course does not know what is being studied. The owner ends up with English lessons
about Arabic instead of Arabic practice.

**Decision:** a per-session language directive, composed at runtime. The interface stays
English; the *material* and the *quiz items* are in the target language.

## Your tasks

### 24.1 — the session's language

**Modify:** `src/core/contracts/chat.ts` (`ChatSettings.language?: "ar" | "ms" | "en" | null`),
`src/server/chats.ts` (create/save), `app/api/chats/[id]/settings/route.ts` (validate),
`src/server/settings-body.ts` if it parses chat settings, `tests/chat-language.test.ts`.

- A new chat created from a course inherits `courses.language` (segment 23's column); the
  draft route accepts an optional `language`.
- The settings route accepts `language` alongside model/thinking; unknown values are 400.
- Round-trip test: save `ar`, reload the record, assert it persists; a `null` clears it.

### 24.2 — the directive (pure + composition)

**Create:** `src/core/waffle/language.ts` with:

```ts
export function languageDirective(language: "ar" | "ms" | "en" | null): string | null;
```

Return `null` for `null`/`"en"` (English is the default and needs no directive). For `ar`:
a compact paragraph telling the model to use Arabic for examples, drills, quiz items and
vocabulary; English for explanations, corrections and meta-commentary; to vocalise new
Arabic words (harakat) and transliterate/gloss them; to accept answers in Arabic or
transliteration. For `ms`: the same in Bahasa Melayu, English explanations, no forced
Arabic script.

**Modify:** `src/agent/teacher-agent.ts` — accept the session language in
`AgentBuildOptions`, and append the directive **after** the composed base/agent/shared
segments (it must win over generic voice rules). Same path for the practice agent
(`AgentKind === "practice"`).

Tests (`tests/chat-language-directive.test.ts`): the composed system prompt for `ar`
contains the directive and the words "harakat" and "transliterate"; for `null` it contains
neither; for `ms` it says "Bahasa Melayu"; the base prompt is unchanged without it; the
existing prompt-composition tests still pass.

### 24.3 — the UI

**Modify:** `app/chat/new/page.tsx` (a language picker: None / Arabic / Bahasa Melayu),
`components/chat.tsx` or the composer's header (show the active language as a small mono
chip, and let it be changed through the settings route),
`components/waffle/academic/course-page.tsx` (the course language already exists from 23;
"Start a session in this language" sets it on the new chat).

- The chip is quiet: `AR` / `MS` in mono, no flags, no colour beyond the existing palette.
- Changing the language mid-session writes the chat settings; the next turn uses it (agents
  are stateless per turn).
- The capture dialog and task UI are **not** language-aware; this is a chat feature.

Tests: render pins for the picker and the chip; the settings PATCH is sent once.

### 24.4 — practice/quiz behaviour

The practice prompt already demands production from the learner. With a directive, quiz
items are posed in the target language. Add to the directive: "pose the question in the
target language, but accept an answer in either script or transliteration; correct in
English, then restate the correct target-language form."

Test: the practice composed prompt contains the directive when set, and a scripted
practice turn (the existing faux engine) receives a system prompt containing it.

## Pitfalls

- Do not edit `src/agent/prompts/teacher/*` or `practice/*` to hard-code a language. The
  directive is runtime data; the base prompts must stay language-neutral and their tests
  untouched.
- Do not set `dir="rtl"` anywhere; Arabic output is handled by `dir="auto"` from segment 22.
- Do not localise the interface.
- A language on a chat is a *teaching* preference, not a translation request: English
  explanations stay English.
- If `courses.language` is null and the material has a language, inherit the material's.

## Acceptance

- A chat created from an Arabic course composes a prompt containing the Arabic directive;
  a Malay course composes the Malay one; a normal chat is byte-identical to today.
- The chip shows and changes the language; the next turn obeys it.
- tsc, eslint, and your test files green.
