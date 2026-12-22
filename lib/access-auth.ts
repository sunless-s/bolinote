import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const ACCESS_COOKIE = "bolinote_access";
export const ACCESS_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

type AccessMode = "development-open" | "password" | "misconfigured";

export function accessControlMode(): AccessMode {
  const password = process.env.BOLINOTE_ACCESS_PASSWORD;
  if (!password) return process.env.NODE_ENV === "production" ? "misconfigured" : "development-open";
  return password.length >= 16 ? "password" : "misconfigured";
}

function readCookie(req: Request, name: string): string | null {
  const cookieHeader = req.headers.get("cookie");
  if (!cookieHeader) return null;
  for (const entry of cookieHeader.split(";")) {
    const separator = entry.indexOf("=");
    if (separator < 0 || entry.slice(0, separator).trim() !== name) continue;
    return entry.slice(separator + 1).trim();
  }
  return null;
}

export function verifyAccessSession(req: Request, now = Date.now()): boolean {
  const mode = accessControlMode();
  if (mode === "development-open") return true;
  if (mode !== "password") return false;
  const password = process.env.BOLINOTE_ACCESS_PASSWORD as string;
  const token = readCookie(req, ACCESS_COOKIE);
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return false;
  const expiry = Number(parts[1]);
  if (!Number.isSafeInteger(expiry) || expiry <= now) return false;
  if (!/^[A-Za-z0-9_-]{22}$/.test(parts[2]) || !/^[A-Za-z0-9_-]{43}$/.test(parts[3])) return false;
  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const expected = createHmac("sha256", password).update(payload).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(parts[3], "base64url");
  } catch {
    return false;
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createAccessSessionToken(now = Date.now()): string {
  const password = process.env.BOLINOTE_ACCESS_PASSWORD;
  if (accessControlMode() !== "password" || !password) throw new Error("BOLINOTE_ACCESS_PASSWORD must be at least 16 characters.");
  const expiry = now + ACCESS_COOKIE_MAX_AGE_SECONDS * 1000;
  const nonce = randomBytes(16).toString("base64url");
  const payload = `v1.${expiry}.${nonce}`;
  const signature = createHmac("sha256", password).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function verifyAccessPassword(candidate: unknown): boolean {
  const configured = process.env.BOLINOTE_ACCESS_PASSWORD;
  if (accessControlMode() !== "password" || typeof candidate !== "string") return false;
  const expected = createHmac("sha256", "bolinote-access-check-v1").update(configured as string).digest();
  const provided = createHmac("sha256", "bolinote-access-check-v1").update(candidate).digest();
  return timingSafeEqual(expected, provided);
}
