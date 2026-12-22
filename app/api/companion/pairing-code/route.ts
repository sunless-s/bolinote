import { NextResponse } from "next/server";
import { createPairingCode } from "@/lib/companion-store";
import { isSameSiteMutation, workspaceIdFromRequest } from "@/lib/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const workspaceId = workspaceIdFromRequest(req);
  if (!workspaceId) {
    return NextResponse.json({ ok: false, error: { code: "WORKSPACE_REQUIRED", message: "Refresh BoliNote to establish your private workspace." } }, { status: 401 });
  }
  if (!isSameSiteMutation(req)) {
    return NextResponse.json({ ok: false, error: { code: "CROSS_SITE_REQUEST", message: "Cross-site requests are not accepted." } }, { status: 403 });
  }

  try {
    const pairing = await createPairingCode(workspaceId);
    return NextResponse.json(
      { ok: true as const, data: pairing },
      { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: { code: "INTERNAL_ERROR", message: "Could not create a companion pairing code." } },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
