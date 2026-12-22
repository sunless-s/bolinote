import type { LanguageMode } from "./types";

/**
 * The Web Speech API accepts a single locale hint. Mixed Nepanglish uses the
 * Nepali locale as the closest baseline; final transcription remains on the
 * existing Whisper language-hint path.
 */
export function liveRecognitionLanguage(mode: LanguageMode): string {
  return mode === "english" ? "en-IN" : "ne-NP";
}
