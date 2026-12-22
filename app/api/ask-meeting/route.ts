/**
 * POST /api/ask-meeting
 *
 * Meeting-specific AI chat grounded strictly in one meeting's cleaned
 * transcript. Accepts JSON:
 *   {
 *     transcript: string (required, cleaned transcript of the active meeting),
 *     question:   string (required),
 *     messages:   [{ role: "user" | "assistant", content: string }] (optional history)
 *   }
 *
 * Conversation history lives in frontend state; the server stays stateless.
 */

import { NextResponse } from "next/server";
import { answerMeetingQuestion, ProviderFailure } from "@/lib/gemini";
import type { ApiErrorCode, AskMeetingData, ChatTurn } from "@/lib/types";
import {
  isNonEmptyString,
  isRecord,
  MAX_CHAT_HISTORY,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_QUESTION_CHARS,
  MAX_TRANSCRIPT_CHARS,
} from "@/lib/validation";
import { isSameSiteMutation, workspaceIdFromRequest } from "@/lib/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

function errorResponse(
  status: number,
  code: ApiErrorCode,
  message: string,
): NextResponse {
  return NextResponse.json(
    { ok: false as const, error: { code, message } },
    { status, headers: NO_STORE },
  );
}

function logSafe(scope: string, e: unknown): void {
  const name = e instanceof Error ? e.name : "UnknownError";
  console.error(`[bolinote:${scope}]`, name);
}

export async function POST(req: Request): Promise<Response> {
  if (!workspaceIdFromRequest(req)) {
    return errorResponse(401, "WORKSPACE_REQUIRED", "Refresh BoliNote to establish your private workspace.");
  }
  if (!isSameSiteMutation(req)) {
    return errorResponse(403, "CROSS_SITE_REQUEST", "Cross-site requests are not accepted.");
  }

  try {
    // ---- 1. Parse and validate the JSON body ---------------------------
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return errorResponse(
        400,
        "INVALID_REQUEST",
        "Expected a JSON request body.",
      );
    }
    if (!isRecord(body)) {
      return errorResponse(400, "INVALID_REQUEST", "Invalid request body.");
    }

    const { transcript, question, messages } = body;

    if (!isNonEmptyString(transcript)) {
      return errorResponse(
        400,
        "INVALID_REQUEST",
        "Missing meeting transcript. Process a meeting before chatting.",
      );
    }
    if (transcript.length > MAX_TRANSCRIPT_CHARS) {
      return errorResponse(
        413,
        "PAYLOAD_TOO_LARGE",
        "The meeting transcript is too large to chat with.",
      );
    }
    if (!isNonEmptyString(question)) {
      return errorResponse(400, "INVALID_REQUEST", "A question is required.");
    }
    if (question.trim().length > MAX_QUESTION_CHARS) {
      return errorResponse(
        400,
        "INVALID_REQUEST",
        `The question is too long (maximum ${MAX_QUESTION_CHARS} characters).`,
      );
    }

    // Lenient history handling: skip malformed entries, cap the window.
    const history: ChatTurn[] = [];
    if (Array.isArray(messages)) {
      for (const entry of messages.slice(-MAX_CHAT_HISTORY)) {
        if (
          isRecord(entry) &&
          (entry.role === "user" || entry.role === "assistant") &&
          isNonEmptyString(entry.content) &&
          entry.content.length <= MAX_CHAT_MESSAGE_CHARS
        ) {
          history.push({ role: entry.role, content: entry.content });
        }
      }
    }

    // ---- 2. Verify server configuration --------------------------------
    const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
    if (!geminiApiKey) {
      return errorResponse(
        503,
        "CONFIGURATION_ERROR",
        "Server is missing AI credentials. Set GEMINI_API_KEY in .env.local, then restart the server.",
      );
    }

    // ---- 3. Answer from the meeting context ----------------------------
    let answer: string;
    try {
      answer = await answerMeetingQuestion({
        apiKey: geminiApiKey,
        transcript,
        history,
        question: question.trim(),
      });
    } catch (e) {
      logSafe("ask-meeting", e);
      if (e instanceof ProviderFailure) {
        const status = e.code === "TIMEOUT" ? 504 : 502;
        return errorResponse(status, e.code, e.message);
      }
      return errorResponse(
        502,
        "PROVIDER_ERROR",
        "The chat service is unavailable right now. Please try again.",
      );
    }

    const data: AskMeetingData = { answer };
    return NextResponse.json({ ok: true as const, data }, { headers: NO_STORE });
  } catch (e) {
    logSafe("ask-meeting", e);
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      "An unexpected server error occurred while answering your question.",
    );
  }
}