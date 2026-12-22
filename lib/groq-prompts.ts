import type { LanguageMode } from "./types";

/** Groq's prompt cap is 896 characters; we verify prompts in UTF-8 bytes. */
export const GROQ_MAX_PROMPT_BYTES = 896;

const NEPALI_VOCABULARY = "बैठक, निर्णय, बजेट, योजना, ग्राहक, भुक्तानी";
const ENGLISH_VOCABULARY = "meeting, project, budget, deadline, client, payment, report";

/** Keep language guidance short enough for Groq's prompt limit. */
export function buildWhisperPrompt(mode: LanguageMode): string {
  if (mode === "nepali") {
    return (
      "यो नेपाली बैठकको रेकर्डिङ हो। देवनागरीमा जस्ताको तस्तै लेख्नुहोस्। " +
      "नाम, मिति, संख्या र अंग्रेजी शब्दहरू जस्ताको तस्तै राख्नुहोस्। " +
      `शब्दावली: ${NEPALI_VOCABULARY}.`
    );
  }
  if (mode === "english") {
    return (
      "Transcribe the English business meeting accurately. Preserve names, dates and numbers. " +
      "Keep Nepali words exactly as spoken; do not translate."
    );
  }
  return (
    "Transcribe Nepanglish as spoken: speakers mix Nepali and English. " +
    "Keep both languages and code-switching; do not translate. Preserve names, dates and numbers. " +
    `Nepali terms: ${NEPALI_VOCABULARY}. English terms: ${ENGLISH_VOCABULARY}.`
  );
}

/** Undefined means Whisper should auto-detect the mixed Nepanglish audio. */
export function forcedWhisperLanguage(
  mode: LanguageMode,
): "ne" | "en" | undefined {
  if (mode === "nepali") return "ne";
  if (mode === "english") return "en";
  return undefined;
}
