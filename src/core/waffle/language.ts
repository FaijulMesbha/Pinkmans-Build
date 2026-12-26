/**
 * THE SESSION'S TEACHING LANGUAGE (segment 24, language addendum L7).
 *
 * A language on a chat is a TEACHING preference, not a translation request
 * and not interface localisation: the learner reads and answers in the
 * target language, while explanations, corrections and meta-commentary
 * stay in English. The directive is composed at runtime (teacher-agent's
 * system prompt) — never baked into `src/agent/prompts/**`, which stays
 * language-neutral.
 *
 * Pure: no IO, no clock, no imports outside `src/core`.
 */
import type { ChatLanguage } from "../contracts/chat.ts";

const ARABIC_DIRECTIVE =
	"LANGUAGE OF TEACHING — SPOKEN ARABIC. Teach everyday conversational Arabic (العامية / ʿāmmiyya), not academic MSA (فصحى) and not textbook drills. " +
	"At the first lesson, ask which dialect the learner wants — Egyptian, Levantine/Shami, Gulf, or no preference; with no preference, default to Egyptian — then stay in that dialect consistently. " +
	"Prioritize practical phrases, natural short dialogues, listening and speaking practice, and pronunciation guidance; give every example in Arabic script with Latin transliteration alongside it. " +
	"Keep explanations, corrections, and meta-commentary in English. " +
	"Skip classical grammar, i'rab/case endings, and heavy vocalization (harakat); teach MSA only when the learner needs it for formal contexts. " +
	"Accept answers in Arabic script, transliteration, or English; correct gently, then restate the answer naturally in the target dialect.";

const MALAY_DIRECTIVE =
	"LANGUAGE OF TEACHING — BAHASA MELAYU. This session's subject language is Bahasa Melayu. " +
	"Use Bahasa Melayu for examples, drills, quiz items, and vocabulary; keep explanations, corrections, and meta-commentary in English. " +
	"Write Malay in ordinary Latin script — never force Arabic or Jawi script — and gloss new Malay words in English the first time they appear. " +
	"Pose the question in the target language, but accept an answer in either script or transliteration; " +
	"correct in English, then restate the correct Bahasa Melayu form.";

/**
 * The system-prompt directive for a session language.
 *
 * `null` and `"en"` compose NOTHING: English is the app's default voice and
 * the base prompts already assume it — a directive there would only add
 * noise and change the byte-identical base prompt. Arabic and Bahasa
 * Melayu each get one compact paragraph that wins over generic voice rules
 * because the agent appends it AFTER the composed segments.
 */
export function languageDirective(language: ChatLanguage | null): string | null {
	if (language === "ar") return ARABIC_DIRECTIVE;
	if (language === "ms") return MALAY_DIRECTIVE;
	return null;
}
