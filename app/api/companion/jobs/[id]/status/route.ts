import { NextResponse } from "next/server";
import { authenticateCompanionRequest } from "@/lib/companion-http";
import { updateCompanionJobStatus } from "@/lib/companion-jobs";
import { isSafeMeetingId } from "@/lib/meeting-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const ALLOWED = new Set(["joining", "waiting_for_admission", "recording", "transcribing", "failed"]);

export async function POST(req: Request, { params }: RouteContext): Promise<Response> {
  const device = await authenticateCompanionRequest(req);
  if (!device) {
    return NextResponse.json({ ok: false, error: { code: "DEVICE_UNAUTHORIZED", message: "This companion is not paired or has been revoked." } }, { status: 401 });
  }
  const { id } = await params;
  if (!isSafeMeetingId(id)) {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Invalid job id." } }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Expected a JSON body." } }, { status: 400 });
  }
  if (!body || typeof body !== "object" || !("status" in body)) {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "A job status is required." } }, { status: 400 });
  }
  const payload = body as Record<string, unknown>;
  if (typeof payload.status !== "string" || !ALLOWED.has(payload.status)) {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Unsupported companion status." } }, { status: 400 });
  }

  const result = await updateCompanionJobStatus({
    id,
    workspaceId: device.workspaceId,
    deviceId: device.id,
    status: payload.status as "joining" | "waiting_for_admission" | "recording" | "transcribing" | "failed",
    event: typeof payload.event === "string" && /^[a-z0-9_]{3,60}$/.test(payload.event) ? payload.event : "companion_progress",
    note: typeof payload.note === "string" ? payload.note : undefined,
    errorCode: typeof payload.errorCode === "string" ? payload.errorCode : undefined,
  });
  if (!result) {
    return NextResponse.json({ ok: false, error: { code: "NOT_FOUND", message: "This companion does not own that active job." } }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json({ ok: true as const, data: { meetingId: id, status: result.status } }, { headers: { "Cache-Control": "no-store" } });
}
