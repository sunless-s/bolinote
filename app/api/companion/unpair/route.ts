import { NextResponse } from "next/server";
import { authenticateCompanionRequest } from "@/lib/companion-http";
import { revokeCompanionDevice } from "@/lib/companion-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const device = await authenticateCompanionRequest(req);
  if (!device) {
    return NextResponse.json({ ok: false, error: { code: "DEVICE_UNAUTHORIZED", message: "This companion is not paired or has already been revoked." } }, { status: 401 });
  }
  await revokeCompanionDevice(device.id, device.workspaceId);
  return NextResponse.json({ ok: true as const, data: { deviceId: device.id } }, { headers: { "Cache-Control": "no-store" } });
}
