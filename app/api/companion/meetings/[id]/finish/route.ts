import { NextResponse } from "next/server";
import { authenticateCompanionRequest } from "@/lib/companion-http";
import { releaseCompletedCompanionJob } from "@/lib/companion-jobs";
import { finishFromTranscript, mapPipelineError, readPipelineConfig } from "@/lib/bot-pipeline";
import { isSafeMeetingId, readRecord, toSummary } from "@/lib/meeting-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function errorResponse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ ok: false as const, error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request, { params }: RouteContext): Promise<Response> {
  const device = await authenticateCompanionRequest(req);
  if (!device) return errorResponse(401, "DEVICE_UNAUTHORIZED", "This companion is not paired or has been revoked.");
  const { id } = await params;
  if (!isSafeMeetingId(id)) return errorResponse(400, "INVALID_REQUEST", "Invalid job id.");
  const record = await readRecord(id);
  if (!record || record.ownerId !== device.workspaceId || record.assignedDeviceId !== device.id) {
    return errorResponse(404, "NOT_FOUND", "This companion does not own that job.");
  }
  if (record.status !== "transcribing") return errorResponse(409, "INVALID_STATE", "This meeting is not ready to finish transcription.");
  const parts = record.transcriptionParts ?? [];
  if (!record.audioSegmentCount || parts.length !== record.audioSegmentCount || parts.some((part) => !part.transcript.trim())) {
    return errorResponse(409, "TRANSCRIPTION_INCOMPLETE", "Every local audio segment must be transcribed before analysis can start.");
  }

  let config;
  try {
    config = readPipelineConfig();
  } catch (error) {
    const [code, message] = mapPipelineError(error);
    return errorResponse(503, code, message);
  }

  const transcript = parts.sort((a, b) => a.index - b.index).map((part) => part.transcript.trim()).join("\n\n");
  const completed = await finishFromTranscript(record, transcript, config, Date.now());
  await releaseCompletedCompanionJob(id);
  return NextResponse.json(
    { ok: true as const, data: { meeting: toSummary(completed) } },
    { headers: { "Cache-Control": "no-store" } },
  );
}
