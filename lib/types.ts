/**
 * Shared types for BoliNote.
 * Used by both client components and server API routes (must stay dependency-free).
 */

export const LANGUAGE_MODES = ["nepanglish", "nepali", "english"] as const;
export type LanguageMode = (typeof LANGUAGE_MODES)[number];

export const OUTPUT_LANGUAGES = ["original", "nepali", "english"] as const;
export type OutputLanguage = (typeof OUTPUT_LANGUAGES)[number];

export const OUTPUT_LANGUAGE_META: Record<
  OutputLanguage,
  { name: string; shortName: string; hint: string }
> = {
  original: {
    name: "Preserve original",
    shortName: "Original",
    hint: "Transcript stays as spoken; summaries follow the meeting language; minutes stay Nepali.",
  },
  nepali: {
    name: "Nepali (Devanagari)",
    shortName: "Nepali",
    hint: "Transcript, summary, key points, actions and minutes in Nepali.",
  },
  english: {
    name: "English",
    shortName: "English",
    hint: "Transcript, summary, key points, actions and minutes in English.",
  },
};

export const LANGUAGE_MODE_META: Record<
  LanguageMode,
  { name: string; hint: string }
> = {
  nepanglish: { name: "Nepanglish", hint: "Mixed Nepali + English (default)" },
  nepali: { name: "Nepali", hint: "Pure Nepali (Devanagari)" },
  english: { name: "English", hint: "English with Nepali accent" },
};

/** A single extracted action item from a meeting. */
export interface ActionItem {
  task: string;
  owner: string;
  deadline: string;
}

/** Structured meeting analysis produced by the Gemini cleanup stage. */
export interface MeetingAnalysis {
  cleanedTranscript: string;
  summary: string;
  keyPoints: string[];
  actionItems: ActionItem[];
  /** Formal meeting minutes in the selected output language. */
  baithakMinutes: string;
}

export type MeetingSource = "recording" | "upload";

/** A processed meeting, persisted (without audio) in localStorage. */
export interface SavedMeeting {
  id: string;
  createdAt: number;
  languageMode: LanguageMode;
  outputLanguage: OutputLanguage;
  source: MeetingSource;
  /** Duration of the source audio in seconds, when known. */
  audioDurationSec?: number;
  result: MeetingAnalysis;
}

export type ChatRole = "user" | "assistant";

/** A chat message shown in the UI. */
export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  createdAt: number;
}

/** A conversation turn sent to the chat API (id-less). */
export interface ChatTurn {
  role: ChatRole;
  content: string;
}

export type ApiErrorCode =
  | "ACCESS_REQUIRED"
  | "ACCESS_CONTROL_NOT_CONFIGURED"
  | "TOO_MANY_ATTEMPTS"
  | "WORKSPACE_REQUIRED"
  | "CROSS_SITE_REQUEST"
  | "CONFIGURATION_ERROR"
  | "INVALID_REQUEST"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_FILE"
  | "EMPTY_TRANSCRIPT"
  | "PROVIDER_ERROR"
  | "PROVIDER_INVALID_OUTPUT"
  | "TIMEOUT"
  | "INTERNAL_ERROR";

export interface ApiErrorDiagnostic {
  /** Safe, non-content metadata returned only by the local development API. */
  provider: "groq";
  stage: "transcription";
  model?: string;
  errorName?: string;
  httpStatus?: number;
  errorCode?: string;
  errorType?: string;
  errorParam?: string;
}

export interface ApiErrorBody {
  ok: false;
  error: {
    code: ApiErrorCode;
    message: string;
    diagnostic?: ApiErrorDiagnostic;
  };
}

/** Success payload of POST /api/process-meeting */
export interface ProcessMeetingData {
  analysis: MeetingAnalysis;
  languageMode: LanguageMode;
  outputLanguage: OutputLanguage;
  processedAt: number;
  processingMs: number;
}

/** Success payload of POST /api/ask-meeting */
export interface AskMeetingData {
  answer: string;
}