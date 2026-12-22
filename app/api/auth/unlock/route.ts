import { NextResponse } from "next/server";
import {
  accessControlMode,
  ACCESS_COOKIE,
  ACCESS_COOKIE_MAX_AGE_SECONDS,
  createAccessSessionToken,
  verifyAccessPassword,
} from "@/lib/access-auth";
import { isSameSiteMutation } from "@/lib/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const attemptsByClient = new Map<string, { count: number; windowStartedAt: number; blockedUntil: number }>();
const WINDOW_MS = 15 * 60_000;
const MAX_ATTEMPTS = 8;

function clientKey(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || req.headers.get("x-real-ip")
    || "unknown-client";
}

function error(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ ok: false, error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request): Promise<Response> {
  const mode = accessControlMode();
  if (mode === "misconfigured") {
    return error(503, "ACCESS_CONTROL_NOT_CONFIGURED", "Set a strong BOLINOTE_ACCESS_PASSWORD (at least 16 characters) on the server.");
  }
  if (!isSameSiteMutation(req)) return error(403, "CROSS_SITE_REQUEST", "Cross-site requests are not accepted.");
  if (mode === "development-open") {
    return NextResponse.json({ ok: true as const, data: { unlocked: true } }, { headers: { "Cache-Control": "no-store" } });
  }

  const key = clientKey(req);
  const now = Date.now();
  const prior = attemptsByClient.get(key);
  const attempts = !prior || now - prior.windowStartedAt > WINDOW_MS
    ? { count: 0, windowStartedAt: now, blockedUntil: 0 }
    : prior;
  if (attempts.blockedUntil > now) return error(429, "TOO_MANY_ATTEMPTS", "Too many password attempts. Wait 15 minutes and try again.");

  const length = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > 4_096) return error(413, "INVALID_REQUEST", "Request body is too large.");
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return error(400, "INVALID_REQUEST", "Expected a JSON request body.");
  }
  const candidate = body && typeof body === "object" && "password" in body
    ? (body as { password?: unknown }).password
    : null;
  if (!verifyAccessPassword(candidate)) {
    attempts.count += 1;
    if (attempts.count >= MAX_ATTEMPTS) attempts.blockedUntil = now + WINDOW_MS;
    attemptsByClient.set(key, attempts);
    return error(401, "ACCESS_REQUIRED", "Incorrect workspace password.");
  }
  attemptsByClient.delete(key);

  const response = NextResponse.json({ ok: true as const, data: { unlocked: true } }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(ACCESS_COOKIE, createAccessSessionToken(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ACCESS_COOKIE_MAX_AGE_SECONDS,
    priority: "high",
  });
  return response;
}
