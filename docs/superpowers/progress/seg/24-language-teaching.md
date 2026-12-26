# Segment 24 — Language-aware teaching

status: done
commits: d92f4dd, 1220301, be9a87a, 267cb88
gates: tsc=0 eslint=0 tests=31/31
evidence: `NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/chat-language.test.ts tests/chat-language-directive.test.ts tests/chat-language-ui.test.ts tests/chat-language-practice.test.ts` -> 31/31 (11 suites); `node node_modules/typescript/bin/tsc --noEmit` -> 0; `node node_modules/eslint/bin/eslint.js .` -> 0; adjacent regressions (`tests/prompt-overrides.test.ts` 17/17, `tests/render-new-session.test.tsx` + `tests/academic-ui.test.tsx` + `tests/waffle-materials-ui.test.ts` + `tests/esc-layering.test.ts` 41/41, `tests/chat-birth-stamp.test.ts` + `tests/settings-body.test.ts` + `tests/practice-flow.test.ts` 32/32)

## Tasks

- [x] 24.1 `ChatSettings.language` + create/save/route validation
- [x] 24.2 `languageDirective` + composition into teacher and practice prompts
- [x] 24.3 Language picker + session chip + course inheritance
- [x] 24.4 Practice/quiz directive + scripted-turn test

## Notes

**What shipped, in one paragraph.** A session can now carry a teaching language
(`"ar" | "ms" | "en" | null`) and every turn composes a runtime directive from it:
Arabic/Malay material, drills and quiz items; English explanations, corrections and
meta-commentary. The base prompts in `src/agent/prompts/**` are untouched — the directive
is appended after the composed base/agent/shared segments in `baseAgentOptions`, so it wins
over generic voice rules but never leaks into an English session (byte-identical prompt
when the language is null/en). The interface stays English; no `dir="rtl"`, no
localisation, no language-aware capture/task UI.

**Contracts later waves must use (names are final).**
- `src/core/contracts/chat.ts`: `CHAT_LANGUAGES` (`["ar","ms","en"]`), `type ChatLanguage
  = "ar" | "ms" | "en"`, `isChatLanguage(value)`; `ChatSettings.language?: ChatLanguage |
  null` on the record. `undefined` = never set, `null` = explicitly cleared.
- `src/core/waffle/language.ts`: `languageDirective(language: ChatLanguage | null): string
  | null` — null for null/en; the Arabic paragraph names "harakat" and "transliterate";
  the Malay one names "Bahasa Melayu" and forbids forced Arabic/Jawi script. Both carry
  the quiz rule ("Pose the question in the target language, but accept an answer in either
  script or transliteration; correct in English, then restate the correct target-language
  form.").
- `src/agent/teacher-agent.ts`: `AgentBuildOptions.language?: ChatLanguage | null`.
  `baseAgentOptions` appends the directive for ALL THREE kinds (prober, teacher, practice)
  — the prober asks probe quizzes too, so the language applies from turn 1.
- `src/server/chats.ts`: `createChatSession(title, { kind?, settings? })` — one create +
  one settings stamp (empty settings leave `record.settings` absent, the pre-24 birth
  shape). The route stamps the strong-slot model/thinking and the optional language in
  that one call.
- `POST /api/chats` body now accepts `language?: "ar"|"ms"|"en"|null`; an unknown value is
  a 400. `PUT /api/chats/[id]/settings` accepts `language` alongside model/thinking
  (unknown -> 400), keeps the stored language when the key is absent, and an explicit
  `null` clears it.
- `components/chat.tsx`: `LANGUAGE_OPTIONS`, `languageChipLabel`, `sessionLanguageChip`
  (`PUT` one write), `SessionLanguageChip`, `LanguagePicker`, `DraftLanguageSurface`,
  `saveSessionLanguage(request, chatId, language, currentSettings)`,
  `chatSettingsUrl(chatId)`.
- `components/waffle/academic/course-page.tsx`: `startCourseSession(course, request)` ->
  `/chat/<id>` (POSTs `{title, language}`; omits the key for a null language) and
  `CoursePage.onStartSession` (the header button renders only when `course.language` is
  set; label "Start a session in this language"). `CourseSurface` navigates with
  `window.location.assign` — a full navigation, chosen because `CourseSurface` is rendered
  by `renderToStaticMarkup` tests that have no Next router provider; `useRouter` there
  throws in that harness.
- `components/new-session.tsx`: `NewSession`/`startDraftSession` take an optional
  `language` (5th arg) and put it on the create; null/absent omits the key.

**Ownership exceptions (recorded here and as deviation #35).** The brief requires the
language to reach `AgentBuildOptions`, and that object is built only in
`src/server/chat-handler.ts` (agentOpts, `record.settings` already in scope) — one option
line was added there. The draft picker cannot influence the create without the draft
shell's create seam, so `components/new-session.tsx` gained the optional `language` prop
and the create field. Both files belong to no segment; W9 is one worktree, so there is no
merge risk. No other unowned file was touched (barrels untouched — `teacher-agent.ts`
imports `language.ts` directly).

**Behaviour worth knowing.**
- The settings route is replace-whole. To keep the two independent writers from wiping
  each other, an ABSENT `language` key keeps the stored language (the model picker sends
  only `{model, thinkingLevel}`) and an explicit `null` clears it (the chip sends the
  language alongside the record's current model/thinking, so a chip write never clears a
  model pick). This is deviation #34.
- `saveSessionLanguage` sends `{...current, language}`. If the record GET on mount failed,
  `current` is undefined and only the language rides — the route still accepts it, but
  model overrides would fall back; the mount read failing is the only window.
- The chip reads the record once on mount (`GET /api/chats/:id`); it shows `EN`/`AR`/`MS`
  and its menu offers None/Arabic/Bahasa Melayu. `null` and `"en"` both show `EN`.
- A course with `language: null` shows no start-session button; the learner can still set
  the language from the chat chip after starting a plain session.
- The course-page button starts an EMPTY session (no prompt); the learner types the first
  message. There is no automatic "teach me this course" prompt because the course page
  has no material selected.

**Not demonstrated here (manual).** The acceptance's live model output in Arabic/Malay
(harakat, transliteration, quiz posing) needs a real provider key and a real course — no
network or model download is allowed in this segment, so the suite pins the composition
(the system prompt the faux engine receives) instead of model prose.

**Gates.** My four files: 31/31 (11 suites). Adjacent suites re-run green: prompt
overrides 17/17, the four UI files 41/41, birth-stamp/settings-body/practice-flow 32/32.
The full suite was deliberately not run (the wave merge owns it).

## Blocked

(nothing)

## Deviations

<!-- WAVE:DEVIATION
id: 34
decision: The per-chat settings PUT keeps a stored teaching language when the body OMITS `language`, while an explicit `language: null` clears it; all other ChatSettings fields keep their replace-whole semantics.
reasoning: The language is an independent teaching preference written by a different surface than the model picker, but both use the one replace-whole settings route. Without this rule either a model pick (which sends only `{model, thinkingLevel}`) wipes the language or a language pick (which sends the language alongside the current model) has to re-send model state it may have read stale. The brief's "a null clears it" makes explicit null the clear signal, so absent can mean keep; model/thinking still replace-whole exactly as before, and a client that wants to clear everything still clears the language with null.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 35
decision: Segment 24 added one `language` option line to `src/server/chat-handler.ts` and an optional `language` prop/create field to `components/new-session.tsx` — neither file is in this segment's ownership row.
reasoning: The brief requires the session language in AgentBuildOptions and "the next turn obeys it"; teacher-agent cannot read the record itself (agent → server would bind config paths in every agent-only test and invert the layering), and the only construction site is chat-handler's agentOpts where `record.settings` is already in scope. The draft picker on /chat/new likewise cannot reach the create call without the draft shell's seam. Both files are unowned by any segment and W9 runs one worktree, so no parallel writer exists; the edits are one option line and one optional field, and every other change stayed inside 24's paths.
when: 2026-11-01
-->
