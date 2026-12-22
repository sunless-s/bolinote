import { NextResponse } from "next/server";
import { claimPairingCode } from "@/lib/companion-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" } as const;

export async function POST(req: Request): Promise<Response> {
  const length = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > 4_096) {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Request body is too large." } }, { status: 413, headers: NO_STORE });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Expected a JSON request body." } }, { status: 400, headers: NO_STORE });
  }
  const code = body && typeof body === "object" && "code" in body ? (body as { code?: unknown }).code : null;
  const claimed = await claimPairingCode(code);
  if (!claimed) {
    // Deliberately do not reveal whether a code was malformed, expired, or used.
    return NextResponse.json({ ok: false, error: { code: "PAIRING_CODE_INVALID", message: "That pairing code is invalid, expired, or already used. Create a new code in BoliNote." } }, { status: 400, headers: NO_STORE });
  }
  return NextResponse.json(
    { ok: true as const, data: { deviceId: claimed.device.id, deviceToken: claimed.token } },
    { headers: NO_STORE },
  );
}
