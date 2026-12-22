import { NextResponse } from "next/server";
import { listCompanionDevices } from "@/lib/companion-store";
import { workspaceIdFromRequest } from "@/lib/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const workspaceId = workspaceIdFromRequest(req);
  if (!workspaceId) {
    return NextResponse.json({ ok: false, error: { code: "WORKSPACE_REQUIRED", message: "Refresh BoliNote to establish your private workspace." } }, { status: 401 });
  }
  const devices = await listCompanionDevices(workspaceId);
  return NextResponse.json(
    { ok: true as const, data: { devices } },
    { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
  );
}
