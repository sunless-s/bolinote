import { createHash, randomBytes } from "node:crypto";
import { verifyAccessSession } from "./access-auth";

/**
 * BoliNote uses an unguessable, HttpOnly workspace
 * capability rather than pretending that the app already has user accounts.
 * The raw capability never reaches JavaScript; only its SHA-256 workspace id
 * is persisted on the server. Clearing browser cookies creates a new workspace.
 */
export const WORKSPACE_COOKIE = "bolinote_workspace";
export const WORKSPACE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const WORKSPACE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function createWorkspaceToken(): string {
  return randomBytes(32).toString("base64url");
}

export function isWorkspaceToken(value: unknown): value is string {
  return typeof value === "string" && WORKSPACE_TOKEN_PATTERN.test(value);
}

/** Stable, non-secret identifier used to scope records and paired devices. */
export function workspaceIdFromToken(token: string): string {
  if (!isWorkspaceToken(token)) throw new Error("Invalid workspace token");
  return createHash("sha256").update(token).digest("hex");
}

export function readWorkspaceToken(req: Request): string | null {
  const cookieHeader = req.headers.get("cookie");
  if (!cookieHeader) return null;
  for (const entry of cookieHeader.split(";")) {
    const separator = entry.indexOf("=");
    if (separator < 0) continue;
    if (entry.slice(0, separator).trim() !== WORKSPACE_COOKIE) continue;
    const value = entry.slice(separator + 1).trim();
    return isWorkspaceToken(value) ? value : null;
  }
  return null;
}

export function workspaceIdFromRequest(req: Request): string | null {
  if (!verifyAccessSession(req)) return null;
  const token = readWorkspaceToken(req);
  return token ? workspaceIdFromToken(token) : null;
}

/**
 * Reject cross-site state changes. Same-origin browser requests include Origin;
 * Sec-Fetch-Site is a fallback for browsers/proxies that omit it. Companion
 * API requests use bearer authentication and do not call this helper.
 */
export function isSameSiteMutation(req: Request): boolean {
  const fetchSite = req.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite === "cross-site") return false;

  const origin = req.headers.get("origin");
  if (!origin) return fetchSite !== "cross-site";

  let expectedOrigin: string;
  try {
    const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const host = forwardedHost || req.headers.get("host");
    const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const protocol = forwardedProto || new URL(req.url).protocol.replace(/:$/, "");
    expectedOrigin = host ? new URL(`${protocol}://${host}`).origin : new URL(req.url).origin;
    return new URL(origin).origin === expectedOrigin;
  } catch {
    return false;
  }
}
