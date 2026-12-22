/**
 * /api/bot/meetings — filesystem-backed control plane for the local bot worker.
 *
 * GET  lists saved jobs and reports whether the server-side browser worker is healthy.
 * POST validates an allowlisted meeting URL and writes a server-target queue record.
 * DELETE removes a meeting folder; an active worker notices the missing record
 * and stops its browser/recorder.
 */

import { NextResponse } from "next/server";
import { ConfigurationError, readPipelineConfig } from "@/lib/bot-pipeline";
import {
  createMeetingId,
  deleteMeeting,
  isSafeMeetingId,
  listRecords,
  readRecord,
  redactMeetingUrl,
  isBotWorkerOnline,
  saveRecord,
  toSummary,
  type BotMeetingRecord,
  type MeetingSummary,
} from "@/lib/meeting-store";
import { isSameSiteMutation, workspaceIdFromRequest } from "@/lib/workspace-auth";
import { validateJoinAt, validateMeetingUrl } from "@/lib/bot-validation";
import { parseLanguageMode } from "@/lib/validation";
import type { LanguageMode } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

function errorResponse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { ok: false as const, error: { code, message } },
    { status, headers: NO_STORE },
  );
}

const safeLog = (scope: string, e: unknown): void => {
  const name = e instanceof Error ? e.name : "UnknownError";
  console.error(`[bolinote:${scope}]`, name);
};

export async function GET(req: Request): Promise<Response> {
  const workspaceId = workspaceIdFromRequest(req);
  if (!workspaceId) return errorResponse(401, "WORKSPACE_REQUIRED", "Refresh BoliNote to establish your private workspace.");
  try {
    const [records, serverWorkerOnline] = await Promise.all([listRecords(), isBotWorkerOnline()]);
    const meetings: MeetingSummary[] = records.filter((record) => record.ownerId === workspaceId).map(toSummary);
    return NextResponse.json(
      { ok: true as const, data: { meetings, serverWorkerOnline } },
      { headers: NO_STORE },
    );
  } catch (e) {
    safeLog("bot-meetings/list", e);
    return errorResponse(500, "INTERNAL_ERROR", "Could not read saved meetings.");
  }
}

export async function POST(req: Request): Promise<Response> {
  const workspaceId = workspaceIdFromRequest(req);
  if (!workspaceId) return errorResponse(401, "WORKSPACE_REQUIRED", "Refresh BoliNote to establish your private workspace.");
  if (!isSameSiteMutation(req)) return errorResponse(403, "CROSS_SITE_REQUEST", "Cross-site requests are not accepted.");

  const length = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > 32 * 1024) {
    return errorResponse(413, "INVALID_REQUEST", "The request body is too large.");
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorResponse(400, "INVALID_REQUEST", "Expected a JSON body.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse(400, "INVALID_REQUEST", "Expected a JSON object.");
  }
  const payload = body as Record<string, unknown>;

  const urlCheck = validateMeetingUrl(payload.meetingUrl);
  if (!urlCheck.ok) return errorResponse(400, "INVALID_REQUEST", urlCheck.message);
  const joinCheck = validateJoinAt(payload.joinAt);
  if (!joinCheck.ok) return errorResponse(400, "INVALID_REQUEST", joinCheck.message);

  const languageRaw = payload.languageMode;
  const parsedMode = parseLanguageMode(languageRaw);
  if (languageRaw !== undefined && languageRaw !== "" && !parsedMode) {
    return errorResponse(400, "INVALID_REQUEST", "Invalid languageMode. Use one of: nepanglish, nepali, english.");
  }
  const languageMode: LanguageMode = parsedMode ?? "nepanglish";
  const rawName = typeof payload.botName === "string" ? payload.botName.trim() : "";
  const botName = (rawName || "BoliNote Notetaker").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 100);

  try {
    readPipelineConfig();
  } catch (e) {
    const message = e instanceof ConfigurationError
      ? e.message
      : "AI processing is not configured on the server.";
    return errorResponse(503, "CONFIGURATION_ERROR", message);
  }
  if (!(await isBotWorkerOnline())) {
    return errorResponse(503, "WORKER_OFFLINE", "The server meeting worker is offline. Try again when it is healthy.");
  }

  const now = Date.now();
  const id = createMeetingId(now);
  const record: BotMeetingRecord = {
    id,
    ownerId: workspaceId,
    executionTarget: "server",
    audioStorage: "server",
    assignedDeviceId: null,
    claimedAt: null,
    transcriptionParts: [],
    createdAt: now,
    updatedAt: now,
    status: joinCheck.joinAt ? "scheduled" : "queued",
    languageMode,
    meetingUrl: urlCheck.url,
    platform: urlCheck.platform,
    botName,
    joinAt: joinCheck.joinAt,
    title: `Meeting — ${new Date(now).toLocaleDateString("en-GB", { dateStyle: "long" })}`,
    audio: null,
    result: null,
    documents: {},
    error: null,
    events: [
      {
        at: now,
        name: joinCheck.joinAt ? "job_scheduled" : "job_queued",
        note: `${urlCheck.platform} · ${redactMeetingUrl(urlCheck.url)}`,
      },
    ],
  };

  try {
    await saveRecord(record);
  } catch (e) {
    safeLog("bot-meetings/save", e);
    return errorResponse(500, "INTERNAL_ERROR", "Could not save the meeting job to local disk. Check the data directory permissions.");
  }

  return NextResponse.json(
    { ok: true as const, data: { meeting: toSummary(record) } },
    { status: 201, headers: NO_STORE },
  );
}

export async function DELETE(req: Request): Promise<Response> {
  const workspaceId = workspaceIdFromRequest(req);
  if (!workspaceId) return errorResponse(401, "WORKSPACE_REQUIRED", "Refresh BoliNote to establish your private workspace.");
  if (!isSameSiteMutation(req)) return errorResponse(403, "CROSS_SITE_REQUEST", "Cross-site requests are not accepted.");
  const id = new URL(req.url).searchParams.get("id");
  if (!isSafeMeetingId(id)) return errorResponse(400, "INVALID_REQUEST", "Missing or invalid meeting id.");
  const existing = await readRecord(id);
  if (!existing || existing.ownerId !== workspaceId) return errorResponse(404, "NOT_FOUND", "Meeting not found.");
  const removed = await deleteMeeting(id);
  if (!removed) return errorResponse(500, "INTERNAL_ERROR", "Could not delete the meeting folder.");
  return NextResponse.json({ ok: true as const, data: { id } }, { headers: NO_STORE });
}
