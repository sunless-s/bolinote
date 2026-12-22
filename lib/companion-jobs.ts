import { open, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import {
  isMeetingCancelled,
  listRecords,
  meetingDir,
  readRecord,
  saveRecord,
  type BotJobStatus,
  type BotMeetingRecord,
} from "./meeting-store";
import { isCompanionDeviceId } from "./companion-store";

const LOCK_STALE_MS = 90_000;
const ACTIVE_STATUSES: BotJobStatus[] = ["joining", "waiting_for_admission", "recording", "transcribing", "analyzing"];

function lockPath(id: string): string {
  return path.join(meetingDir(id), "companion.lock");
}

function pushEvent(record: BotMeetingRecord, name: string, note?: string): void {
  record.events.push({ at: Date.now(), name, ...(note ? { note } : {}) });
  if (record.events.length > 40) record.events = record.events.slice(-40);
}

async function releaseCompanionLock(id: string): Promise<void> {
  await rm(lockPath(id), { force: true }).catch(() => undefined);
}

export interface ClaimedCompanionJob {
  id: string;
  meetingUrl: string;
  platform: string;
  languageMode: BotMeetingRecord["languageMode"];
  botName: string;
  title: string;
  joinAt: string | null;
  reuseAudio: boolean;
  localAudio: { archiveId: string; filename: string; bytes: number; sha256: string; segmentCount: number } | null;
}

export async function claimNextCompanionJob(
  workspaceId: string,
  deviceId: string,
): Promise<ClaimedCompanionJob | null> {
  if (!isCompanionDeviceId(deviceId)) return null;
  const records = await listRecords();
  const owned = records.filter((record) => record.ownerId === workspaceId && record.executionTarget === "companion");

  // A companion that stopped heartbeating during a job is failed closed. Its
  // local audio may still exist; the user can retry from the paired computer.
  for (const record of owned) {
    if (!ACTIVE_STATUSES.includes(record.status) || !record.claimedAt) continue;
    if (Date.now() - record.claimedAt <= LOCK_STALE_MS) continue;
    record.status = "failed";
    record.error = {
      code: "COMPANION_DISCONNECTED",
      message: "The Windows companion stopped responding. Any audio already recorded remains on that PC; reconnect it and retry.",
      at: Date.now(),
    };
    pushEvent(record, "companion_lease_expired");
    await saveRecord(record).catch(() => undefined);
    await releaseCompanionLock(record.id);
  }

  const candidates = owned
    .filter((record) => record.status === "queued" || (
      record.status === "scheduled" && record.joinAt && Date.parse(record.joinAt) <= Date.now()
    ))
    .sort((a, b) => a.createdAt - b.createdAt);

  for (const candidate of candidates) {
    if (await isMeetingCancelled(candidate.id)) continue;
    const file = lockPath(candidate.id);
    let lock;
    try {
      lock = await open(file, "wx", 0o600);
    } catch {
      let age = 0;
      try {
        age = Date.now() - (await stat(file)).mtimeMs;
      } catch {
        continue;
      }
      if (age <= LOCK_STALE_MS) continue;
      await releaseCompanionLock(candidate.id);
      try {
        lock = await open(file, "wx", 0o600);
      } catch {
        continue;
      }
    }

    try {
      const record = await readRecord(candidate.id);
      if (!record || record.ownerId !== workspaceId || record.executionTarget !== "companion") {
        await releaseCompanionLock(candidate.id);
        continue;
      }
      const due = record.status === "queued" || (
        record.status === "scheduled" && record.joinAt && Date.parse(record.joinAt) <= Date.now()
      );
      if (!due) {
        await releaseCompanionLock(candidate.id);
        continue;
      }

      const reuseAudio = Boolean(record.audio && record.audioStorage === "companion" && record.audioArchiveId);
      record.status = reuseAudio ? "transcribing" : "joining";
      record.assignedDeviceId = deviceId;
      record.claimedAt = Date.now();
      record.error = null;
      pushEvent(record, reuseAudio ? "companion_reprocess_claimed" : "companion_job_claimed");
      await saveRecord(record);
      await lock.writeFile(JSON.stringify({ deviceId, claimedAt: record.claimedAt }));
      return {
        id: record.id,
        meetingUrl: record.meetingUrl,
        platform: record.platform,
        languageMode: record.languageMode,
        botName: record.botName,
        title: record.title,
        joinAt: record.joinAt,
        reuseAudio,
        localAudio: reuseAudio && record.audio && record.audioArchiveId
          ? { archiveId: record.audioArchiveId, filename: record.audio.filename, bytes: record.audio.bytes, sha256: record.audio.sha256, segmentCount: record.audioSegmentCount ?? 0 }
          : null,
      };
    } catch (error) {
      await releaseCompanionLock(candidate.id);
      throw error;
    } finally {
      await lock?.close().catch(() => undefined);
    }
  }

  return null;
}

export async function renewCompanionJob(
  id: string,
  workspaceId: string,
  deviceId: string,
): Promise<boolean> {
  if (await isMeetingCancelled(id)) return false;
  const record = await readRecord(id);
  if (!record || record.ownerId !== workspaceId || record.assignedDeviceId !== deviceId || !ACTIVE_STATUSES.includes(record.status)) {
    return false;
  }
  record.claimedAt = Date.now();
  await saveRecord(record);
  const now = new Date();
  await utimes(lockPath(id), now, now).catch(() => undefined);
  return true;
}

export async function updateCompanionJobStatus(opts: {
  id: string;
  workspaceId: string;
  deviceId: string;
  status: "joining" | "waiting_for_admission" | "recording" | "transcribing" | "failed";
  event: string;
  note?: string;
  errorCode?: string;
}): Promise<BotMeetingRecord | null> {
  if (await isMeetingCancelled(opts.id)) return null;
  const record = await readRecord(opts.id);
  if (!record || record.ownerId !== opts.workspaceId || record.assignedDeviceId !== opts.deviceId) return null;
  if (!ACTIVE_STATUSES.includes(record.status)) return null;

  record.status = opts.status;
  record.claimedAt = Date.now();
  if (opts.status === "failed") {
    record.error = {
      code: opts.errorCode && /^[A-Z0-9_]{3,48}$/.test(opts.errorCode) ? opts.errorCode : "COMPANION_JOB_FAILED",
      message: (opts.note || "The local companion could not finish this meeting.").slice(0, 500),
      at: Date.now(),
    };
    pushEvent(record, "failed", record.error.code);
  } else {
    record.error = null;
    pushEvent(record, opts.event, opts.note?.slice(0, 200));
  }
  await saveRecord(record);
  if (opts.status === "failed") await releaseCompanionLock(opts.id);
  else {
    const now = new Date();
    await utimes(lockPath(opts.id), now, now).catch(() => undefined);
  }
  return record;
}

export async function releaseCompletedCompanionJob(id: string): Promise<void> {
  const record = await readRecord(id);
  if (record) {
    record.assignedDeviceId = null;
    record.claimedAt = null;
    await saveRecord(record);
  }
  await releaseCompanionLock(id);
}
