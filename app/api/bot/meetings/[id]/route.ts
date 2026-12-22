import { NextResponse } from "next/server";
import {
  deleteMeeting,
  deleteServerAudio,
  isBotWorkerOnline,
  isSafeMeetingId,
  readRecord,
  saveRecord,
  toSummary,
} from "@/lib/meeting-store";
import { isSameSiteMutation, workspaceIdFromRequest } from "@/lib/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

function errorResponse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ ok: false as const, error: { code, message } }, { status, headers: NO_STORE });
}

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function ownedRecord(req: Request, id: string) {
  const workspaceId = workspaceIdFromRequest(req);
  if (!workspaceId) return { workspaceId: null, record: null };
  const record = await readRecord(id);
  return record?.ownerId === workspaceId
    ? { workspaceId, record }
    : { workspaceId, record: null };
}

export async function GET(req: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  if (!isSafeMeetingId(id)) return errorResponse(400, "INVALID_REQUEST", "Invalid meeting id.");
  const { workspaceId, record } = await ownedRecord(req, id);
  if (!workspaceId) return errorResponse(401, "WORKSPACE_REQUIRED", "Refresh BoliNote to establish your private workspace.");
  if (!record) return errorResponse(404, "NOT_FOUND", "Meeting not found.");
  return NextResponse.json(
    {
      ok: true as const,
      data: {
        meeting: toSummary(record),
        result: record.result,
        documents: record.documents,
        events: record.events,
      },
    },
    { headers: NO_STORE },
  );
}

export async function POST(req: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  if (!isSafeMeetingId(id)) return errorResponse(400, "INVALID_REQUEST", "Invalid meeting id.");
  const { workspaceId, record } = await ownedRecord(req, id);
  if (!workspaceId) return errorResponse(401, "WORKSPACE_REQUIRED", "Refresh BoliNote to establish your private workspace.");
  if (!isSameSiteMutation(req)) return errorResponse(403, "CROSS_SITE_REQUEST", "Cross-site requests are not accepted.");
  if (!record) return errorResponse(404, "NOT_FOUND", "Meeting not found.");
  if (record.status === "ready") {
    return NextResponse.json(
      { ok: true as const, data: { meeting: toSummary(record), alreadyReady: true } },
      { headers: NO_STORE },
    );
  }
  if (["queued", "scheduled", "joining", "waiting_for_admission", "recording", "transcribing", "analyzing"].includes(record.status)) {
    return errorResponse(409, "IN_PROGRESS", "This meeting is still active or queued. Wait for it to finish before retrying.");
  }

  if (!(await isBotWorkerOnline())) return errorResponse(503, "WORKER_OFFLINE", "The server meeting worker is offline. Try the retry again when it is healthy.");
  if (record.audio && record.audioStorage !== "companion" && record.audioExpiresAt && record.audioExpiresAt <= Date.now()) {
    await deleteServerAudio(record, "retention_expired");
  }

  const hasAudio = Boolean(record.audio && record.audioStorage !== "companion");
  record.executionTarget = "server";
  record.audioStorage = "server";
  record.assignedDeviceId = null;
  record.claimedAt = null;
  record.status = "queued";
  record.error = null;
  record.events.push({ at: Date.now(), name: hasAudio ? "audio_retry_queued" : "bot_retry_queued" });
  if (record.events.length > 40) record.events = record.events.slice(-40);
  await saveRecord(record);
  return NextResponse.json(
    { ok: true as const, data: { meeting: toSummary(record), queued: true, reusingAudio: hasAudio } },
    { headers: NO_STORE },
  );
}

export async function DELETE(req: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  if (!isSafeMeetingId(id)) return errorResponse(400, "INVALID_REQUEST", "Invalid meeting id.");
  const workspaceId = workspaceIdFromRequest(req);
  if (!workspaceId) return errorResponse(401, "WORKSPACE_REQUIRED", "Refresh BoliNote to establish your private workspace.");
  if (!isSameSiteMutation(req)) return errorResponse(403, "CROSS_SITE_REQUEST", "Cross-site requests are not accepted.");
  const record = await readRecord(id);
  if (!record || record.ownerId !== workspaceId) return errorResponse(404, "NOT_FOUND", "Meeting not found.");
  const removed = await deleteMeeting(id);
  if (!removed) return errorResponse(500, "INTERNAL_ERROR", "Could not delete the meeting folder from local disk.");
  return NextResponse.json({ ok: true as const, data: { id } }, { headers: NO_STORE });
}
