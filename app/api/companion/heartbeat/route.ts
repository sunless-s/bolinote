import { NextResponse } from "next/server";
import { authenticateCompanionRequest } from "@/lib/companion-http";
import { renewCompanionJob } from "@/lib/companion-jobs";
import { isSafeMeetingId } from "@/lib/meeting-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const device = await authenticateCompanionRequest(req);
  if (!device) {
    return NextResponse.json({ ok: false, error: { code: "DEVICE_UNAUTHORIZED", message: "This companion is not paired or has been revoked." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Expected a JSON body." } }, { status: 400 });
  }
  const jobId = body && typeof body === "object" && "jobId" in body ? (body as { jobId?: unknown }).jobId : null;
  if (jobId !== null && jobId !== undefined) {
    if (!isSafeMeetingId(jobId)) {
      return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Invalid job id." } }, { status: 400 });
    }
    const renewed = await renewCompanionJob(jobId, device.workspaceId, device.id);
    if (!renewed) {
      return NextResponse.json({ ok: false, error: { code: "JOB_LEASE_LOST", message: "The companion no longer owns this job." } }, { status: 409, headers: { "Cache-Control": "no-store" } });
    }
  }
  return NextResponse.json({ ok: true as const, data: { at: Date.now() } }, { headers: { "Cache-Control": "no-store" } });
}
