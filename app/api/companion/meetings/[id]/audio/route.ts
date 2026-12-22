import { NextResponse } from "next/server";
import { authenticateCompanionRequest } from "@/lib/companion-http";
import { isSafeMeetingId, readRecord, saveRecord } from "@/lib/meeting-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(req: Request, { params }: RouteContext): Promise<Response> {
  const device = await authenticateCompanionRequest(req);
  if (!device) {
    return NextResponse.json({ ok: false, error: { code: "DEVICE_UNAUTHORIZED", message: "This companion is not paired or has been revoked." } }, { status: 401 });
  }
  const { id } = await params;
  if (!isSafeMeetingId(id)) {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Invalid job id." } }, { status: 400 });
  }
  const record = await readRecord(id);
  if (!record || record.ownerId !== device.workspaceId || record.assignedDeviceId !== device.id) {
    return NextResponse.json({ ok: false, error: { code: "NOT_FOUND", message: "This companion does not own that job." } }, { status: 404 });
  }
  if (record.status !== "recording" && record.status !== "transcribing") {
    return NextResponse.json({ ok: false, error: { code: "INVALID_STATE", message: "Audio metadata can only be saved for an active recording." } }, { status: 409 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Expected a JSON body." } }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Invalid audio metadata." } }, { status: 400 });
  }
  const payload = body as Record<string, unknown>;
  const bytes = payload.bytes;
  const durationSec = payload.durationSec;
  const segmentCount = payload.segmentCount;
  const sha256 = payload.sha256;
  const archiveId = payload.archiveId;
  if (
    typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0 ||
    typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec <= 0 || durationSec > 24 * 60 * 60 ||
    typeof segmentCount !== "number" || !Number.isInteger(segmentCount) || segmentCount < 1 || segmentCount > 512 ||
    typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256) ||
    typeof archiveId !== "string" || !/^[a-f0-9]{32}$/.test(archiveId)
  ) {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Audio metadata is incomplete or invalid." } }, { status: 400 });
  }

  record.audioStorage = "companion";
  record.audioSegmentCount = segmentCount;
  record.audioArchiveId = archiveId;
  record.audio = {
    filename: "audio.webm",
    bytes,
    sha256: sha256.toLowerCase(),
    savedAt: Date.now(),
    contentType: "audio/webm",
  };
  record.durationSec = Math.round(durationSec);
  record.status = "transcribing";
  record.claimedAt = Date.now();
  record.error = null;
  record.events.push({ at: Date.now(), name: "companion_audio_archived", note: `${segmentCount} local WebM segment(s) · ${bytes} bytes` });
  if (record.events.length > 40) record.events = record.events.slice(-40);
  await saveRecord(record);
  return NextResponse.json({ ok: true as const, data: { audioSegmentCount: segmentCount, audioBytes: bytes } }, { headers: { "Cache-Control": "no-store" } });
}
