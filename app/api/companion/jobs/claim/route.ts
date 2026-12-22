import { NextResponse } from "next/server";
import { authenticateCompanionRequest } from "@/lib/companion-http";
import { claimNextCompanionJob } from "@/lib/companion-jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const device = await authenticateCompanionRequest(req);
  if (!device) {
    return NextResponse.json({ ok: false, error: { code: "DEVICE_UNAUTHORIZED", message: "This companion is not paired or has been revoked." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const job = await claimNextCompanionJob(device.workspaceId, device.id);
    return NextResponse.json({ ok: true as const, data: { job } }, { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } });
  } catch {
    return NextResponse.json({ ok: false, error: { code: "INTERNAL_ERROR", message: "Could not claim a meeting job." } }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
