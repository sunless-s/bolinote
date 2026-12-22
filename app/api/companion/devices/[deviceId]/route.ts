import { NextResponse } from "next/server";
import { isCompanionDeviceId, revokeCompanionDevice } from "@/lib/companion-store";
import { isSameSiteMutation, workspaceIdFromRequest } from "@/lib/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ deviceId: string }>;
}

export async function DELETE(req: Request, { params }: RouteContext): Promise<Response> {
  const workspaceId = workspaceIdFromRequest(req);
  if (!workspaceId) {
    return NextResponse.json({ ok: false, error: { code: "WORKSPACE_REQUIRED", message: "Refresh BoliNote to establish your private workspace." } }, { status: 401 });
  }
  if (!isSameSiteMutation(req)) {
    return NextResponse.json({ ok: false, error: { code: "CROSS_SITE_REQUEST", message: "Cross-site requests are not accepted." } }, { status: 403 });
  }
  const { deviceId } = await params;
  if (!isCompanionDeviceId(deviceId)) {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Invalid companion device id." } }, { status: 400 });
  }
  const revoked = await revokeCompanionDevice(deviceId, workspaceId);
  if (!revoked) {
    return NextResponse.json({ ok: false, error: { code: "NOT_FOUND", message: "Companion device not found." } }, { status: 404 });
  }
  return NextResponse.json({ ok: true as const, data: { deviceId } }, { headers: { "Cache-Control": "no-store" } });
}
