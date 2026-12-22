import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { open, readFile, readdir, rm, writeFile, rename, mkdir } from "node:fs/promises";
import path from "node:path";
import { dataRoot } from "./meeting-store";

const PAIRING_TTL_MS = 10 * 60_000;
const DEVICE_ID_RE = /^dev[a-f0-9]{24}$/;
const PAIRING_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{16}$/;
const BASE32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export interface PairingCodeRecord {
  workspaceId: string;
  createdAt: number;
  expiresAt: number;
}

export interface CompanionDeviceRecord {
  id: string;
  workspaceId: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number | null;
  name: string;
  revokedAt: number | null;
}

export interface PublicCompanionDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
  online: boolean;
}

function companionRoot(): string {
  return path.join(dataRoot(), ".companion");
}

function pairingsDir(): string {
  return path.join(companionRoot(), "pairings");
}

function devicesDir(): string {
  return path.join(companionRoot(), "devices");
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function pairRecordPath(normalizedCode: string): string {
  return path.join(pairingsDir(), `${digest(normalizedCode)}.json`);
}

function deviceRecordPath(id: string): string {
  if (!DEVICE_ID_RE.test(id)) throw new Error("Invalid companion device id");
  return path.join(devicesDir(), `${id}.json`);
}

async function ensureRoot(): Promise<void> {
  await mkdir(pairingsDir(), { recursive: true, mode: 0o700 });
  await mkdir(devicesDir(), { recursive: true, mode: 0o700 });
}

async function writeJsonAtomic(destination: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = `${destination}.tmp-${process.pid}-${randomBytes(5).toString("hex")}`;
  await writeFile(temporary, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temporary, destination);
}

function randomCode(): string {
  const bytes = randomBytes(10); // 80 bits of entropy; short-lived, single-use.
  let bits = 0;
  let accumulator = 0;
  let result = "";
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += BASE32[(accumulator >> bits) & 31];
      accumulator &= (1 << bits) - 1;
    }
  }
  return result;
}

export function normalizePairingCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.toUpperCase().replace(/[\s-]/g, "");
  return PAIRING_CODE_RE.test(normalized) ? normalized : null;
}

export async function createPairingCode(workspaceId: string): Promise<{ code: string; expiresAt: number }> {
  await ensureRoot();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = randomCode();
    const destination = pairRecordPath(code);
    try {
      const file = await open(destination, "wx", 0o600);
      const expiresAt = Date.now() + PAIRING_TTL_MS;
      try {
        await file.writeFile(JSON.stringify({ workspaceId, createdAt: Date.now(), expiresAt } satisfies PairingCodeRecord));
      } finally {
        await file.close();
      }
      return { code, expiresAt };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("Could not create a unique companion pairing code");
}

/** Consume a valid code once and return a bearer token for secure local storage. */
export async function claimPairingCode(
  rawCode: unknown,
): Promise<{ device: CompanionDeviceRecord; token: string } | null> {
  const code = normalizePairingCode(rawCode);
  if (!code) return null;
  await ensureRoot();
  const destination = pairRecordPath(code);
  const lockPath = `${destination}.claim`;
  let lock;
  try {
    lock = await open(lockPath, "wx", 0o600);
  } catch {
    return null;
  }

  try {
    let pairing: PairingCodeRecord;
    try {
      pairing = JSON.parse(await readFile(destination, "utf8")) as PairingCodeRecord;
    } catch {
      return null;
    }
    if (!pairing.workspaceId || pairing.expiresAt < Date.now()) {
      await rm(destination, { force: true });
      return null;
    }

    await rm(destination, { force: true });
    const id = `dev${randomBytes(12).toString("hex")}`;
    const secret = randomBytes(32).toString("base64url");
    const token = `${id}.${secret}`;
    const device: CompanionDeviceRecord = {
      id,
      workspaceId: pairing.workspaceId,
      tokenHash: digest(token),
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
      name: "BoliNote Windows companion",
      revokedAt: null,
    };
    await writeJsonAtomic(deviceRecordPath(id), device);
    return { device, token };
  } finally {
    await lock?.close().catch(() => undefined);
    await rm(lockPath, { force: true }).catch(() => undefined);
  }
}

export async function readCompanionDevice(id: string): Promise<CompanionDeviceRecord | null> {
  if (!DEVICE_ID_RE.test(id)) return null;
  try {
    const record = JSON.parse(await readFile(deviceRecordPath(id), "utf8")) as CompanionDeviceRecord;
    if (record.id !== id || typeof record.workspaceId !== "string" || typeof record.tokenHash !== "string") return null;
    return record;
  } catch {
    return null;
  }
}

export async function authenticateCompanionToken(token: string): Promise<CompanionDeviceRecord | null> {
  const separator = token.indexOf(".");
  if (separator < 0) return null;
  const id = token.slice(0, separator);
  const device = await readCompanionDevice(id);
  if (!device || device.revokedAt) return null;
  const provided = Buffer.from(digest(token), "hex");
  const stored = Buffer.from(device.tokenHash, "hex");
  if (provided.length !== stored.length || !timingSafeEqual(provided, stored)) return null;
  return device;
}

export function companionTokenFromRequest(req: Request): string | null {
  const authorization = req.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  const token = authorization.slice(7).trim();
  return token.length <= 128 ? token : null;
}

export async function touchCompanionDevice(id: string): Promise<void> {
  const device = await readCompanionDevice(id);
  if (!device || device.revokedAt) return;
  const now = Date.now();
  if (device.lastSeenAt !== null && now - device.lastSeenAt < 5_000) return;
  device.lastSeenAt = now;
  await writeJsonAtomic(deviceRecordPath(id), device);
}

export async function listCompanionDevices(workspaceId: string, now = Date.now()): Promise<PublicCompanionDevice[]> {
  await ensureRoot();
  let names: string[];
  try {
    names = await readdir(devicesDir());
  } catch {
    return [];
  }
  const records = await Promise.all(names
    .filter((name) => /^dev[a-f0-9]{24}\.json$/.test(name))
    .map(async (name) => {
      try {
        return JSON.parse(await readFile(path.join(devicesDir(), name), "utf8")) as CompanionDeviceRecord;
      } catch {
        return null;
      }
    }));

  return records
    .filter((device): device is CompanionDeviceRecord => Boolean(
      device && device.workspaceId === workspaceId && !device.revokedAt,
    ))
    .map((device) => ({
      id: device.id,
      name: device.name,
      createdAt: device.createdAt,
      lastSeenAt: device.lastSeenAt,
      online: device.lastSeenAt !== null && now - device.lastSeenAt >= 0 && now - device.lastSeenAt <= 30_000,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function revokeCompanionDevice(id: string, workspaceId: string): Promise<boolean> {
  const device = await readCompanionDevice(id);
  if (!device || device.workspaceId !== workspaceId || device.revokedAt) return false;
  device.revokedAt = Date.now();
  await writeJsonAtomic(deviceRecordPath(id), device);
  return true;
}

export function isCompanionDeviceId(value: unknown): value is string {
  return typeof value === "string" && DEVICE_ID_RE.test(value);
}
