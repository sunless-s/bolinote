/**
 * Stage 1 — Speech-to-text via Groq's hosted Whisper (whisper-large-v3).
 *
 * Server-only: this module must never be imported from client components.
 * The API key is passed in per request from the route handler; nothing is
 * logged and no audio content is persisted.
 */

import Groq from "groq-sdk";
import { normalizeAudioType } from "./validation";
import { buildWhisperPrompt, forcedWhisperLanguage } from "./groq-prompts";
import type { LanguageMode } from "./types";

export { buildWhisperPrompt, forcedWhisperLanguage, GROQ_MAX_PROMPT_BYTES } from "./groq-prompts";

export const WHISPER_MODEL = "whisper-large-v3";
/** Whisper on a 25 MB file can take a while on slow uploads; allow 4 minutes. */
export const GROQ_TIMEOUT_MS = 240_000;
export const GROQ_MAX_RETRIES = 1;

export interface TranscriptionResult {
  transcript: string;
  model: string;
}

export interface TranscribeAudioOptions {
  apiKey: string;
  file: File;
  languageMode: LanguageMode;
  timeoutMs?: number;
}

/** Transcribe one audio file. Throws groq-sdk errors — map them in the route. */
export async function transcribeAudio(
  opts: TranscribeAudioOptions,
): Promise<TranscriptionResult> {
  const language = forcedWhisperLanguage(opts.languageMode);
  const groq = new Groq({
    apiKey: opts.apiKey,
    timeout: opts.timeoutMs ?? GROQ_TIMEOUT_MS,
    maxRetries: GROQ_MAX_RETRIES,
  });

  // Strip browser-only codec parameters from the MIME type (e.g.
  // audio/webm;codecs=opus). The bytes and filename are unchanged; Groq gets
  // the standard container MIME type such as audio/webm.
  const normalizedType = normalizeAudioType(opts.file.type);
  const uploadFile =
    normalizedType && normalizedType !== opts.file.type
      ? new File([opts.file], opts.file.name, {
          type: normalizedType,
          lastModified: opts.file.lastModified,
        })
      : opts.file;

  const result = await groq.audio.transcriptions.create({
    file: uploadFile,
    model: WHISPER_MODEL,
    response_format: "json",
    temperature: 0,
    prompt: buildWhisperPrompt(opts.languageMode),
    ...(language ? { language } : {}),
  });

  return {
    transcript: (result.text ?? "").trim(),
    model: WHISPER_MODEL,
  };
}