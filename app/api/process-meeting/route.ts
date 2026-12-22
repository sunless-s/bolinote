/**
 * POST /api/process-meeting
 *
 * Two-stage pipeline:
 *   Stage 1 — Groq Whisper (whisper-large-v3): speech → raw transcript.
 *   Stage 2 — Gemini (gemini-3.5-flash-lite): cleanup + summary + key points
 *             + action items + formal minutes in the selected output language.
 *
 * Accepts multipart/form-data:
 *   audio        — File (MP3/WAV/M4A/WEBM/OGG, max 25 MB)
 *   languageMode  — "nepanglish" | "nepali" | "english" (Whisper hint; default: nepanglish)
 *   outputLanguage — "original" | "nepali" | "english" (default: original)
 *
 * Audio is processed in memory only and never persisted. No transcript
 * content or credentials are ever logged.
 */

import { NextResponse } from "next/server";
import { analyzeTranscript, ProviderFailure } from "@/lib/gemini";
import { transcribeAudio, WHISPER_MODEL } from "@/lib/groq";
import type { ApiErrorCode, ApiErrorDiagnostic, ProcessMeetingData } from "@/lib/types";
import { parseLanguageMode, parseOutputLanguage, validateAudioFile } from "@/lib/validation";
import { isSameSiteMutation, workspaceIdFromRequest } from "@/lib/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

function errorResponse(
  status: number,
  code: ApiErrorCode,
  message: string,
  diagnostic?: ApiErrorDiagnostic,
): NextResponse {
  const safeDiagnostic =
    process.env.NODE_ENV !== "production" && diagnostic ? { diagnostic } : {};
  return NextResponse.json(
    { ok: false as const, error: { code, message, ...safeDiagnostic } },
    { status, headers: NO_STORE },
  );
}

/** Keep diagnostics useful without logging provider messages, transcript, audio or keys. */
function safeLogField(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const field = value.trim();
  return /^[A-Za-z0-9_.-]{1,80}$/.test(field) ? field : undefined;
}

function providerErrorDetails(record: Record<string, unknown>): Record<string, unknown> {
  const outer =
    record.error && typeof record.error === "object" && !Array.isArray(record.error)
      ? (record.error as Record<string, unknown>)
      : {};
  // SDK error objects hold the full response body in `.error`; Groq's body
  // commonly wraps its own fields in another `{ error: ... }` object.
  return outer.error && typeof outer.error === "object" && !Array.isArray(outer.error)
    ? (outer.error as Record<string, unknown>)
    : outer;
}

function groqDiagnostic(e: unknown): ApiErrorDiagnostic {
  const record = e && typeof e === "object" ? (e as Record<string, unknown>) : {};
  const details = providerErrorDetails(record);
  const name = e instanceof Error ? safeLogField(e.constructor.name) : undefined;
  const status = typeof record.status === "number" && record.status >= 100 && record.status <= 599
    ? record.status
    : undefined;
  const errorCode = safeLogField(details.code) ?? safeLogField(record.code);
  const errorType = safeLogField(details.type) ?? safeLogField(record.type);
  const errorParam = safeLogField(details.param) ?? safeLogField(record.param);

  return {
    provider: "groq",
    stage: "transcription",
    model: WHISPER_MODEL,
    ...(name ? { errorName: name } : {}),
    ...(status ? { httpStatus: status } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(errorType ? { errorType } : {}),
    ...(errorParam ? { errorParam } : {}),
  };
}

function logSafe(scope: string, e: unknown): void {
  const record = e && typeof e === "object" ? (e as Record<string, unknown>) : {};
  const name = e instanceof Error ? e.constructor.name : "UnknownError";
  const status = typeof record.status === "number" ? record.status : undefined;
  const details = providerErrorDetails(record);
  const code = safeLogField(details.code) ?? safeLogField(record.code);
  const type = safeLogField(details.type) ?? safeLogField(record.type);
  const param = safeLogField(details.param) ?? safeLogField(record.param);
  const fields = [
    typeof status === "number" ? `http=${status}` : undefined,
    code ? `code=${code}` : undefined,
    type ? `type=${type}` : undefined,
    param ? `param=${param}` : undefined,
  ].filter((field): field is string => Boolean(field));
  console.error(`[bolinote:${scope}]`, name, ...fields);
}

function mapTranscriptionError(e: unknown): {
  status: number;
  code: ApiErrorCode;
  message: string;
} {
  const err = e as { status?: number } | null;
  const name = e instanceof Error ? e.constructor.name : "";
  const status = typeof err?.status === "number" ? err.status : undefined;

  if (
    name === "APIConnectionTimeoutError" ||
    name === "TimeoutError" ||
    name === "AbortError"
  ) {
    return {
      status: 504,
      code: "TIMEOUT",
      message:
        "Transcription timed out. Please try again, ideally with a shorter audio file.",
    };
  }
  if (status === 401 || status === 403) {
    return {
      status: 502,
      code: "PROVIDER_ERROR",
      message:
        "Groq rejected the API key. Please check GROQ_API_KEY in .env.local on the server.",
    };
  }
  if (status === 429) {
    return {
      status: 502,
      code: "PROVIDER_ERROR",
      message:
        "Groq rate limit or quota reached. Please wait a moment and try again.",
    };
  }
  if (status === 413) {
    return {
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
      message:
        "Groq rejected the upload as too large. Please try a shorter audio file under 20 MB.",
    };
  }
  if (status !== undefined && status >= 400 && status < 500) {
    return {
      status: 502,
      code: "PROVIDER_ERROR",
      message:
        "Groq could not process this audio. Please make sure the file is a valid, playable audio recording.",
    };
  }
  return {
    status: 502,
    code: "PROVIDER_ERROR",
    message: "The transcription service is unavailable right now. Please try again.",
  };
}

function mapAnalysisError(e: unknown): {
  status: number;
  code: ApiErrorCode;
  message: string;
} {
  if (e instanceof ProviderFailure) {
    if (e.code === "TIMEOUT") {
      return { status: 504, code: "TIMEOUT", message: e.message };
    }
    if (e.code === "PROVIDER_INVALID_OUTPUT") {
      return {
        status: 502,
        code: "PROVIDER_INVALID_OUTPUT",
        message: e.message,
      };
    }
    return { status: 502, code: "PROVIDER_ERROR", message: e.message };
  }
  return {
    status: 502,
    code: "PROVIDER_ERROR",
    message: "The analysis service is unavailable right now. Please try again.",
  };
}

export async function POST(req: Request): Promise<Response> {
  if (!workspaceIdFromRequest(req)) {
    return errorResponse(401, "WORKSPACE_REQUIRED", "Refresh BoliNote to establish your private workspace.");
  }
  if (!isSameSiteMutation(req)) {
    return errorResponse(403, "CROSS_SITE_REQUEST", "Cross-site requests are not accepted.");
  }
  const startedAt = Date.now();

  try {
    // ---- 1. Parse the multipart request -------------------------------
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return errorResponse(
        400,
        "INVALID_REQUEST",
        'Expected a multipart/form-data request with an "audio" file field.',
      );
    }

    const audio = form.get("audio");
    if (!(audio instanceof File)) {
      return errorResponse(
        400,
        "INVALID_REQUEST",
        'Missing audio file. Attach the recording or uploaded file as the "audio" field.',
      );
    }

    const languageModeRaw = form.get("languageMode");
    const languageMode = parseLanguageMode(languageModeRaw);
    if (
      languageModeRaw !== null &&
      languageModeRaw !== "" &&
      !languageMode
    ) {
      return errorResponse(
        400,
        "INVALID_REQUEST",
        "Invalid languageMode. Use one of: nepanglish, nepali, english.",
      );
    }
    const mode = languageMode ?? "nepanglish";

    const outputLanguageRaw = form.get("outputLanguage");
    const outputLanguage = parseOutputLanguage(outputLanguageRaw);
    if (
      outputLanguageRaw !== null &&
      outputLanguageRaw !== "" &&
      !outputLanguage
    ) {
      return errorResponse(
        400,
        "INVALID_REQUEST",
        "Invalid outputLanguage. Use one of: original, nepali, english.",
      );
    }
    const output = outputLanguage ?? "original";

    // ---- 2. Validate the audio file (server-side, never trust client) --
    const fileCheck = validateAudioFile(audio);
    if (!fileCheck.ok) {
      const status =
        fileCheck.code === "PAYLOAD_TOO_LARGE"
          ? 413
          : fileCheck.code === "UNSUPPORTED_FILE"
            ? 415
            : 400;
      return errorResponse(status, fileCheck.code, fileCheck.message);
    }

    // ---- 3. Verify server configuration --------------------------------
    const groqApiKey = process.env.GROQ_API_KEY?.trim();
    const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
    if (!groqApiKey || !geminiApiKey) {
      return errorResponse(
        503,
        "CONFIGURATION_ERROR",
        "Server is missing AI credentials. Set GROQ_API_KEY and GEMINI_API_KEY in .env.local, then restart the server.",
      );
    }

    // ---- 4. Stage 1: Groq Whisper transcription -------------------------
    let transcript = "";
    try {
      const result = await transcribeAudio({
        apiKey: groqApiKey,
        file: audio,
        languageMode: mode,
      });
      transcript = result.transcript;
    } catch (e) {
      logSafe("process-meeting/groq", e);
      const mapped = mapTranscriptionError(e);
      return errorResponse(mapped.status, mapped.code, mapped.message, groqDiagnostic(e));
    }

    if (!transcript) {
      return errorResponse(
        422,
        "EMPTY_TRANSCRIPT",
        "No speech could be detected in this audio. Please try a clearer recording or a different file.",
      );
    }

    // ---- 5. Stage 2: Gemini cleanup + structured analysis ---------------
    let analysis;
    try {
      analysis = await analyzeTranscript({
        apiKey: geminiApiKey,
        transcript,
        languageMode: mode,
        outputLanguage: output,
      });
    } catch (e) {
      logSafe("process-meeting/gemini", e);
      const mapped = mapAnalysisError(e);
      return errorResponse(mapped.status, mapped.code, mapped.message);
    }

    const data: ProcessMeetingData = {
      analysis,
      languageMode: mode,
      outputLanguage: output,
      processedAt: Date.now(),
      processingMs: Date.now() - startedAt,
    };
    return NextResponse.json({ ok: true as const, data }, { headers: NO_STORE });
  } catch (e) {
    logSafe("process-meeting", e);
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      "An unexpected server error occurred while processing the meeting.",
    );
  }
}