/**
 * Typed client-side wrappers around the BoliNote API routes.
 * Browser-only (uses fetch against same-origin routes).
 */

import { ApiClientErrorClass } from "./api-error";
import type { ApiErrorDiagnostic, ChatTurn, LanguageMode, MeetingAnalysis, OutputLanguage } from "./types";
import { isRecord, missingValueForOutputLanguage, validateAnalysis } from "./validation";

export { ApiClientErrorClass as ApiClientError };

// Must exceed the server's worst-case pipeline time
// (Groq 240s + Gemini 180s = 420s) so the client never aborts a request
// the server could still complete.
const CLIENT_TIMEOUT_MS = 450_000;

function fallbackCodeForStatus(status: number): string {
  if (status === 413) return "PAYLOAD_TOO_LARGE";
  if (status === 415) return "UNSUPPORTED_FILE";
  if (status === 400 || status === 422) return "INVALID_REQUEST";
  if (status === 503) return "CONFIGURATION_ERROR";
  if (status === 504) return "TIMEOUT";
  return "INTERNAL_ERROR";
}

function parseApiDiagnostic(value: unknown): ApiErrorDiagnostic | undefined {
  if (
    !isRecord(value) ||
    value.provider !== "groq" ||
    value.stage !== "transcription"
  ) {
    return undefined;
  }

  const safeString = (input: unknown): string | undefined =>
    typeof input === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(input)
      ? input
      : undefined;
  const diagnostic: ApiErrorDiagnostic = {
    provider: "groq",
    stage: "transcription",
  };
  const model = safeString(value.model);
  const errorName = safeString(value.errorName);
  const errorCode = safeString(value.errorCode);
  const errorType = safeString(value.errorType);
  const errorParam = safeString(value.errorParam);
  if (model) diagnostic.model = model;
  if (errorName) diagnostic.errorName = errorName;
  if (errorCode) diagnostic.errorCode = errorCode;
  if (errorType) diagnostic.errorType = errorType;
  if (errorParam) diagnostic.errorParam = errorParam;
  if (
    typeof value.httpStatus === "number" &&
    Number.isInteger(value.httpStatus) &&
    value.httpStatus >= 100 &&
    value.httpStatus <= 599
  ) {
    diagnostic.httpStatus = value.httpStatus;
  }
  return diagnostic;
}

async function readError(res: Response): Promise<ApiClientErrorClass> {
  let code = fallbackCodeForStatus(res.status);
  let message = `The server returned an error (HTTP ${res.status}).`;
  let diagnostic: ApiErrorDiagnostic | undefined;
  try {
    const body: unknown = await res.json();
    if (
      isRecord(body) &&
      body.ok === false &&
      isRecord(body.error) &&
      typeof body.error.message === "string" &&
      body.error.message.length > 0
    ) {
      if (typeof body.error.code === "string") code = body.error.code;
      message = body.error.message;
      diagnostic = parseApiDiagnostic(body.error.diagnostic);
    }
  } catch {
    /* non-JSON error body — keep defaults */
  }
  return new ApiClientErrorClass(code, message, res.status, diagnostic);
}

async function request(url: string, init: RequestInit): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new ApiClientErrorClass(
        "TIMEOUT",
        "The request took too long and was cancelled. Please try again.",
        0,
      );
    }
    throw new ApiClientErrorClass(
      "INTERNAL_ERROR",
      "Network error — could not reach the server. Check your connection and try again.",
      0,
    );
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw await readError(res);
  try {
    return await res.json();
  } catch {
    throw new ApiClientErrorClass(
      "INTERNAL_ERROR",
      "The server returned an unreadable response.",
      res.status,
    );
  }
}

export interface ProcessMeetingClientResult {
  analysis: MeetingAnalysis;
  outputLanguage: OutputLanguage;
  processedAt: number;
  processingMs: number;
}

export async function processMeeting(opts: {
  file: File;
  languageMode: LanguageMode;
  outputLanguage: OutputLanguage;
}): Promise<ProcessMeetingClientResult> {
  const form = new FormData();
  form.append("audio", opts.file, opts.file.name);
  form.append("languageMode", opts.languageMode);
  form.append("outputLanguage", opts.outputLanguage);

  const json = await request("/api/process-meeting", {
    method: "POST",
    body: form,
  });

  if (!isRecord(json) || json.ok !== true || !isRecord(json.data)) {
    throw new ApiClientErrorClass(
      "INTERNAL_ERROR",
      "Unexpected response from the server.",
      200,
    );
  }
  const analysis = validateAnalysis(
    json.data.analysis,
    missingValueForOutputLanguage(opts.outputLanguage),
  );
  if (!analysis) {
    throw new ApiClientErrorClass(
      "INTERNAL_ERROR",
      "The server returned a malformed meeting analysis.",
      200,
    );
  }
  return {
    analysis,
    outputLanguage: opts.outputLanguage,
    processedAt:
      typeof json.data.processedAt === "number" ? json.data.processedAt : Date.now(),
    processingMs:
      typeof json.data.processingMs === "number" ? json.data.processingMs : 0,
  };
}

export async function askMeeting(opts: {
  transcript: string;
  history: ChatTurn[];
  question: string;
}): Promise<string> {
  const json = await request("/api/ask-meeting", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transcript: opts.transcript,
      question: opts.question,
      messages: opts.history,
    }),
  });

  if (
    !isRecord(json) ||
    json.ok !== true ||
    !isRecord(json.data) ||
    typeof json.data.answer !== "string" ||
    json.data.answer.trim().length === 0
  ) {
    throw new ApiClientErrorClass(
      "INTERNAL_ERROR",
      "The server returned an unexpected chat response.",
      200,
    );
  }
  return (json.data.answer as string).trim();
}