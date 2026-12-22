/**
 * Pure validation utilities shared by the browser UI and the API routes.
 * The server NEVER trusts client-side validation alone — every rule here is
 * re-applied inside the route handlers.
 */

import type { ActionItem, LanguageMode, MeetingAnalysis, OutputLanguage } from "./types";
import { LANGUAGE_MODES, OUTPUT_LANGUAGES } from "./types";

/** 25 MB hard limit for uploaded/recorded audio (also the Groq Whisper cap). */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

/** Sanity caps for the chat endpoint. */
export const MAX_TRANSCRIPT_CHARS = 500_000;
export const MAX_QUESTION_CHARS = 4_000;
export const MAX_CHAT_MESSAGE_CHARS = 20_000;
export const MAX_CHAT_HISTORY = 20;

/** Placeholder used when the transcript does not state a value. */
export const NOT_MENTIONED = "उल्लेख नभएको";

export interface AllowedAudioFormat {
  label: string;
  exts: string[];
  mimes: string[];
}

/**
 * Accepted audio formats. MP3/WAV/M4A/WEBM are the documented upload formats;
 * OGG is additionally accepted because Firefox MediaRecorder produces it and
 * Groq Whisper supports it.
 */
export const ALLOWED_AUDIO_FORMATS: AllowedAudioFormat[] = [
  {
    label: "MP3",
    exts: ["mp3"],
    mimes: ["audio/mpeg", "audio/mp3", "audio/mpg"],
  },
  {
    label: "WAV",
    exts: ["wav"],
    mimes: ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"],
  },
  {
    label: "M4A",
    exts: ["m4a", "mp4"],
    mimes: ["audio/mp4", "audio/x-m4a", "audio/m4a", "audio/aac", "audio/mp4a-latm"],
  },
  {
    label: "WEBM",
    exts: ["webm"],
    mimes: ["audio/webm", "audio/weba"],
  },
  {
    label: "OGG",
    exts: ["ogg", "oga", "opus"],
    mimes: ["audio/ogg", "application/ogg"],
  },
];

export const ACCEPTED_AUDIO_INPUT_VALUE =
  ".mp3,.wav,.m4a,.webm,.ogg,audio/mpeg,audio/wav,audio/mp4,audio/webm,audio/ogg";

export type FileValidationFailureCode =
  | "INVALID_REQUEST"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_FILE";

export type FileValidationResult =
  | { ok: true }
  | { ok: false; code: FileValidationFailureCode; message: string };

/** Lowercase a MIME type and strip parameters (e.g. ";codecs=opus"). */
export function normalizeAudioType(type: string): string {
  return type.split(";")[0].trim().toLowerCase();
}

/**
 * Validate an audio file-like object (name/type/size).
 * Accepts a loose shape so it can be unit-tested without constructing a File.
 */
export function validateAudioFile(file: {
  name?: unknown;
  type?: unknown;
  size?: unknown;
}): FileValidationResult {
  if (typeof file !== "object" || file === null) {
    return { ok: false, code: "INVALID_REQUEST", message: "No audio file received." };
  }

  const name = typeof file.name === "string" ? file.name : "";
  const rawType = typeof file.type === "string" ? file.type : "";
  const size = typeof file.size === "number" ? file.size : NaN;

  if (!Number.isFinite(size) || size <= 0) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "The audio file is empty or could not be read. Please record or pick a valid file.",
    };
  }

  if (size > MAX_AUDIO_BYTES) {
    return {
      ok: false,
      code: "PAYLOAD_TOO_LARGE",
      message: `The audio file is too large (${(size / (1024 * 1024)).toFixed(1)} MB). The maximum allowed size is 25 MB.`,
    };
  }

  const normType = normalizeAudioType(rawType);

  // Never accept video containers even if the extension looks audio-ish.
  if (normType.startsWith("video/")) {
    return {
      ok: false,
      code: "UNSUPPORTED_FILE",
      message: "Video files are not supported. Please provide an audio-only file (MP3, WAV, M4A or WEBM).",
    };
  }

  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const extMatch = ALLOWED_AUDIO_FORMATS.find((f) => f.exts.includes(ext));
  const mimeMatch = normType
    ? ALLOWED_AUDIO_FORMATS.find((f) => f.mimes.includes(normType))
    : undefined;

  if (!extMatch && !mimeMatch) {
    return {
      ok: false,
      code: "UNSUPPORTED_FILE",
      message: `Unsupported file type${rawType ? ` "${rawType}"` : ""}. Allowed formats: MP3, WAV, M4A, WEBM${ext ? ` (got ".${ext}")` : ""}.`,
    };
  }

  return { ok: true };
}

/** Parse an untrusted language-mode string. Returns null when invalid. */
export function parseLanguageMode(value: unknown): LanguageMode | null {
  if (typeof value !== "string") return null;
  const lower = value.trim().toLowerCase();
  return (LANGUAGE_MODES as readonly string[]).includes(lower)
    ? (lower as LanguageMode)
    : null;
}

/** Parse the selected Gemini output/translation language. */
export function parseOutputLanguage(value: unknown): OutputLanguage | null {
  if (typeof value !== "string") return null;
  const lower = value.trim().toLowerCase();
  return (OUTPUT_LANGUAGES as readonly string[]).includes(lower)
    ? (lower as OutputLanguage)
    : null;
}

/** Localized placeholder for missing action-item owner/deadline fields. */
export function missingValueForOutputLanguage(outputLanguage: OutputLanguage): string {
  return outputLanguage === "english" ? "Not mentioned" : NOT_MENTIONED;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Validate/normalize one action item. Missing owner/deadline get the placeholder. */
export function validateActionItem(
  value: unknown,
  missingValue = NOT_MENTIONED,
): ActionItem | null {
  if (!isRecord(value)) return null;
  const { task, owner, deadline } = value;
  if (!isNonEmptyString(task)) return null;
  return {
    task: task.trim(),
    owner: isNonEmptyString(owner) ? owner.trim() : missingValue,
    deadline: isNonEmptyString(deadline) ? deadline.trim() : missingValue,
  };
}

/**
 * Runtime-validate the structured JSON that Gemini must return.
 * Returns a normalized MeetingAnalysis, or null when the payload is unusable.
 */
export function validateAnalysis(
  value: unknown,
  missingValue = NOT_MENTIONED,
): MeetingAnalysis | null {
  if (!isRecord(value)) return null;
  const { cleanedTranscript, summary, keyPoints, actionItems, baithakMinutes } = value;

  if (
    !isNonEmptyString(cleanedTranscript) ||
    !isNonEmptyString(summary) ||
    !isNonEmptyString(baithakMinutes)
  ) {
    return null;
  }
  if (!Array.isArray(keyPoints) || !keyPoints.every(isNonEmptyString)) return null;
  if (!Array.isArray(actionItems)) return null;

  const items: ActionItem[] = [];
  for (const raw of actionItems) {
    const item = validateActionItem(raw, missingValue);
    if (!item) return null;
    items.push(item);
  }

  return {
    cleanedTranscript: cleanedTranscript.trim(),
    summary: summary.trim(),
    keyPoints: keyPoints.map((k) => (k as string).trim()).filter((k) => k.length > 0),
    actionItems: items,
    baithakMinutes: baithakMinutes.trim(),
  };
}

/** Strip a wrapping ```...``` code fence (any label), if present. */
export function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*```$/);
  if (fenced && fenced[1]) return fenced[1].trim();
  return trimmed;
}

/** JSON.parse with fence stripping; returns null instead of throwing. */
export function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(stripJsonFences(text));
  } catch {
    return null;
  }
}

/**
 * Last-resort extraction: find the first balanced top-level JSON object in a
 * string that may contain surrounding prose. Returns null when nothing parses.
 */
export function extractFirstJsonObject(text: string): unknown {
  if (typeof text !== "string") return null;
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Correction instruction appended when the model produced unusable JSON. */
export function buildCorrectionPrompt(previousOutput: string): string {
  const snippet = previousOutput.slice(0, 2000);
  return [
    "Your previous response was NOT a single valid JSON object matching the required schema.",
    "Respond again with ONLY the corrected JSON object — no markdown fences, no explanations, no prose before or after.",
    "Every required field must be present: cleanedTranscript (string), summary (string), keyPoints (array of strings), actionItems (array of {task, owner, deadline} objects), baithakMinutes (string).",
    snippet ? `Your previous (invalid) response started with:\n${snippet}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}