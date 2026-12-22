import { NextResponse } from "next/server";
import { accessControlMode, verifyAccessSession } from "@/lib/access-auth";
import {
  createWorkspaceToken,
  readWorkspaceToken,
  WORKSPACE_COOKIE,
  WORKSPACE_COOKIE_MAX_AGE_SECONDS,
} from "@/lib/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Establishes the protected access session and random browser workspace. */
export async function GET(req: Request): Promise<Response> {
  const mode = accessControlMode();
  if (mode === "misconfigured") {
    return NextResponse.json(
      { ok: false, error: { code: "ACCESS_CONTROL_NOT_CONFIGURED", message: "BoliNote access control is not configured. Set a strong BOLINOTE_ACCESS_PASSWORD (at least 16 characters) on the server." } },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (mode === "password" && !verifyAccessSession(req)) {
    return NextResponse.json(
      { ok: false, requiresPassword: true, error: { code: "ACCESS_REQUIRED", message: "Enter your BoliNote workspace access password." } },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const existing = readWorkspaceToken(req);
  const response = NextResponse.json(
    { ok: true as const, data: { ready: true } },
    { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
  );
  if (!existing) {
    response.cookies.set(WORKSPACE_COOKIE, createWorkspaceToken(), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: WORKSPACE_COOKIE_MAX_AGE_SECONDS,
      priority: "high",
    });
  }
  return response;
}
