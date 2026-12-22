import {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  safeStorage,
  session,
} from "electron";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { joinMeeting, MeetingJoinError, waitForMeetingEnd, type BrowserSession, type CompanionJob } from "./meeting";

const APP_TITLE = "BoliNote Companion";
const POLL_INTERVAL_MS = 4_000;
const SEGMENT_LENGTH_MS = 10 * 60_000;
const MAX_MEETING_MS = 4 * 60 * 60_000;
const SAFE_ID = /^[A-Za-z0-9_-]{6,64}$/;
const SAFE_ARCHIVE_ID = /^[a-f0-9]{32}$/;

interface LocalConfig {
  serverUrl: string;
  deviceId: string;
}

interface AudioSegmentMeta {
  segmentIndex: number;
  filename: string;
  bytes: number;
  sha256: string;
  absolutePath: string;
}

interface SegmentWriter {
  stream: WriteStream;
  hash: ReturnType<typeof createHash>;
  bytes: number;
  absolutePath: string;
  filename: string;
}

interface ApiError extends Error {
  status?: number;
  code?: string;
}

let mainWindow: BrowserWindow | null = null;
let serverUrl = "";
let deviceId = "";
let deviceToken: string | null = null;
let audioCaptureReady = false;
let includeMicrophone = false;
let agentStarted = false;
let activeJobId: string | null = null;
let activeArchiveId: string | null = null;
const activeRecordings = new Map<string, SegmentWriter>();
let shuttingDown = false;
let busy = false;
const pendingRecorderCommands = new Map<string, (value: Record<string, unknown>) => void>();

function configPath(): string {
  return path.join(app.getPath("userData"), "companion-config.json");
}

function tokenPath(): string {
  return path.join(app.getPath("userData"), "device-token.bin");
}

function recordingsRoot(): string {
  return path.join(app.getPath("documents"), "BoliNote", "Recordings");
}

function safeState(): Record<string, unknown> {
  return {
    paired: Boolean(deviceToken),
    serverUrl,
    deviceId,
    audioCaptureReady,
    includeMicrophone,
    recordingsPath: recordingsRoot(),
    recording: busy,
    message: busy ? "Meeting companion is working" : deviceToken ? "Paired and checking for meeting jobs" : "Not connected — pair this PC in BoliNote",
  };
}

function publishStatus(message: string, recording = busy): void {
  mainWindow?.webContents.send("agent:status", {
    ...safeState(),
    message,
    recording,
  });
}

function normalizeServerUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error("Enter the full HTTPS address of your BoliNote website.");
  }
  const localhost = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(localhost && parsed.protocol === "http:")) {
    throw new Error("For security, BoliNote Companion requires an HTTPS website URL (HTTP is allowed only for localhost testing).");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== "/" && parsed.pathname !== "")) {
    throw new Error("Enter only the BoliNote website origin, without a path, query, or password.");
  }
  return parsed.origin;
}

async function loadLocalCredentials(): Promise<void> {
  try {
    const config = JSON.parse(await readFile(configPath(), "utf8")) as LocalConfig;
    serverUrl = normalizeServerUrl(config.serverUrl);
    deviceId = typeof config.deviceId === "string" ? config.deviceId : "";
  } catch {
    serverUrl = "";
    deviceId = "";
  }

  if (!deviceId || !safeStorage.isEncryptionAvailable()) return;
  try {
    const encrypted = await readFile(tokenPath());
    deviceToken = safeStorage.decryptString(encrypted);
  } catch {
    deviceToken = null;
  }
}

async function saveLocalCredentials(token: string, nextServerUrl: string, nextDeviceId: string): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Windows secure storage is unavailable. The device token was not saved; check your Windows user profile and try again.");
  }
  await mkdir(app.getPath("userData"), { recursive: true });
  const encrypted = safeStorage.encryptString(token);
  const tokenTemp = `${tokenPath()}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  await writeFile(tokenTemp, encrypted, { mode: 0o600 });
  await rename(tokenTemp, tokenPath());
  const config: LocalConfig = { serverUrl: nextServerUrl, deviceId: nextDeviceId };
  const temp = `${configPath()}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  await writeFile(temp, JSON.stringify(config, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temp, configPath());
  serverUrl = nextServerUrl;
  deviceId = nextDeviceId;
  deviceToken = token;
}

async function clearLocalCredentials(): Promise<void> {
  deviceToken = null;
  deviceId = "";
  await rm(tokenPath(), { force: true }).catch(() => undefined);
  try {
    const config: LocalConfig = { serverUrl, deviceId: "" };
    await writeFile(configPath(), JSON.stringify(config, null, 2), { encoding: "utf8", mode: 0o600 });
  } catch {
    // The token is already removed; config cleanup is best-effort.
  }
}

function apiUrl(route: string, baseUrl = serverUrl): string {
  if (!baseUrl) throw new Error("Pair this PC with a BoliNote website first.");
  return `${baseUrl}${route}`;
}

async function requestJson<T = Record<string, unknown>>(
  route: string,
  init: RequestInit = {},
  authenticated = true,
  baseUrl = serverUrl,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (authenticated) {
    if (!deviceToken) throw new Error("This PC is not paired with BoliNote.");
    headers.set("Authorization", `Bearer ${deviceToken}`);
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(apiUrl(route, baseUrl), { ...init, headers, cache: "no-store" });
  let payload: Record<string, unknown> | null = null;
  try {
    payload = await response.json() as Record<string, unknown>;
  } catch {
    // Keep the generic error below.
  }
  if (!response.ok || payload?.ok !== true) {
    const error = payload && typeof payload.error === "object" && payload.error !== null
      ? payload.error as Record<string, unknown>
      : {};
    const result = new Error(typeof error.message === "string" ? error.message : `BoliNote returned HTTP ${response.status}.`) as ApiError;
    result.status = response.status;
    result.code = typeof error.code === "string" ? error.code : undefined;
    if (response.status === 401 && authenticated) {
      await clearLocalCredentials();
      publishStatus("This companion was revoked or disconnected. Pair it again in BoliNote.", false);
    }
    throw result;
  }
  return payload as T;
}

async function pairDevice(rawServerUrl: string, code: string): Promise<Record<string, unknown>> {
  const nextServerUrl = normalizeServerUrl(rawServerUrl);
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Windows secure storage is unavailable. BoliNote cannot safely store the pairing token on this PC.");
  }
  const pairing = await requestJson<{
    ok: true;
    data: { deviceId: string; deviceToken: string };
  }>("/api/companion/pair", {
    method: "POST",
    body: JSON.stringify({ code: code.trim() }),
  }, false, nextServerUrl);
  if (!pairing.data?.deviceId || !pairing.data?.deviceToken) throw new Error("BoliNote returned an incomplete pairing response.");
  await saveLocalCredentials(pairing.data.deviceToken, nextServerUrl, pairing.data.deviceId);
  startAgentLoop();
  publishStatus("Paired securely. Enable audio capture before using meeting jobs.", false);
  return { ok: true, state: safeState() };
}

async function unpairDevice(): Promise<Record<string, unknown>> {
  if (deviceToken) {
    await requestJson("/api/companion/unpair", { method: "POST", body: JSON.stringify({}) }).catch(() => undefined);
  }
  await clearLocalCredentials();
  audioCaptureReady = false;
  publishStatus("Device token removed from this PC.", false);
  return { ok: true, state: safeState() };
}

function assertMainWindowSender(sender: Electron.WebContents): void {
  if (!mainWindow || sender !== mainWindow.webContents) throw new Error("Untrusted renderer request.");
}

function segmentKey(jobId: string, segmentIndex: number): string {
  if (!SAFE_ID.test(jobId) || !Number.isInteger(segmentIndex) || segmentIndex < 1 || segmentIndex > 512) {
    throw new Error("Invalid recording segment identity.");
  }
  return `${jobId}:${segmentIndex}`;
}

function segmentDirectory(jobId: string): string {
  if (!SAFE_ID.test(jobId) || !activeArchiveId || !SAFE_ARCHIVE_ID.test(activeArchiveId)) {
    throw new Error("Invalid local recording folder.");
  }
  return path.join(recordingsRoot(), jobId, activeArchiveId);
}

async function openRecordingSegment(jobId: string, segmentIndex: number): Promise<void> {
  if (jobId !== activeJobId) throw new Error("This meeting is no longer active.");
  const key = segmentKey(jobId, segmentIndex);
  if (activeRecordings.has(key)) throw new Error("This recording segment is already open.");
  const directory = segmentDirectory(jobId);
  await mkdir(directory, { recursive: true });
  const filename = `audio-${String(segmentIndex).padStart(4, "0")}.webm`;
  const absolutePath = path.join(directory, filename);
  const stream = createWriteStream(absolutePath, { flags: "wx", mode: 0o600 });
  await new Promise<void>((resolve, reject) => {
    stream.once("open", () => resolve());
    stream.once("error", reject);
  });
  activeRecordings.set(key, { stream, hash: createHash("sha256"), bytes: 0, absolutePath, filename });
}

async function writeRecordingChunk(jobId: string, segmentIndex: number, data: Uint8Array): Promise<void> {
  const key = segmentKey(jobId, segmentIndex);
  const writer = activeRecordings.get(key);
  if (!writer || jobId !== activeJobId) throw new Error("No active local recording segment was found.");
  if (!(data instanceof Uint8Array) || data.byteLength <= 0 || data.byteLength > 2 * 1024 * 1024) {
    throw new Error("Invalid local audio chunk.");
  }
  const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  await new Promise<void>((resolve, reject) => {
    writer.stream.write(buffer, (error) => error ? reject(error) : resolve());
  });
  writer.hash.update(buffer);
  writer.bytes += buffer.byteLength;
}

async function closeRecordingSegment(jobId: string, segmentIndex: number): Promise<AudioSegmentMeta> {
  const key = segmentKey(jobId, segmentIndex);
  const writer = activeRecordings.get(key);
  if (!writer) throw new Error("No open audio segment was found.");
  await new Promise<void>((resolve, reject) => {
    writer.stream.once("error", reject);
    writer.stream.end(() => resolve());
  });
  activeRecordings.delete(key);
  if (writer.bytes <= 0) throw new Error("The local audio segment is empty.");
  return {
    segmentIndex,
    filename: writer.filename,
    bytes: writer.bytes,
    sha256: writer.hash.digest("hex"),
    absolutePath: writer.absolutePath,
  };
}

function sendRecorderCommand(command: { type: "start" | "stop"; jobId: string; segmentIndex: number }): Promise<Record<string, unknown>> {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.reject(new Error("BoliNote Companion window is closed."));
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingRecorderCommands.delete(requestId);
      reject(new Error("The audio recorder did not respond in time."));
    }, 30_000);
    pendingRecorderCommands.set(requestId, (result) => {
      clearTimeout(timeout);
      if (result.ok === true) resolve(result);
      else reject(new Error(typeof result.message === "string" ? result.message : "Local audio capture failed."));
    });
    mainWindow?.webContents.send("recorder:command", { requestId, ...command });
  });
}

async function startRecordingSegment(jobId: string, segmentIndex: number): Promise<void> {
  await sendRecorderCommand({ type: "start", jobId, segmentIndex });
}

async function stopRecordingSegment(jobId: string, segmentIndex: number): Promise<AudioSegmentMeta> {
  const response = await sendRecorderCommand({ type: "stop", jobId, segmentIndex });
  if (!response.metadata || typeof response.metadata !== "object") throw new Error("The recorder did not return segment metadata.");
  return response.metadata as AudioSegmentMeta;
}

async function heartbeat(jobId?: string): Promise<void> {
  const response = await requestJson<{ ok: true }>("/api/companion/heartbeat", {
    method: "POST",
    body: JSON.stringify(jobId ? { jobId } : {}),
  });
  void response;
}

async function setJobStatus(
  job: CompanionJob,
  status: "joining" | "waiting_for_admission" | "recording" | "transcribing" | "failed",
  event: string,
  note?: string,
  errorCode?: string,
): Promise<void> {
  await requestJson(`/api/companion/jobs/${job.id}/status`, {
    method: "POST",
    body: JSON.stringify({ status, event, note, errorCode }),
  });
}

async function uploadAudioMetadata(job: CompanionJob, archiveId: string, segments: AudioSegmentMeta[], durationSec: number): Promise<void> {
  const bytes = segments.reduce((total, segment) => total + segment.bytes, 0);
  const digest = createHash("sha256").update(segments.map((segment) => segment.sha256).join(":" )).digest("hex");
  await requestJson(`/api/companion/meetings/${job.id}/audio`, {
    method: "POST",
    body: JSON.stringify({ archiveId, bytes, durationSec: Math.max(1, Math.round(durationSec)), segmentCount: segments.length, sha256: digest }),
  });
}

async function archiveDirectory(jobId: string, archiveId: string): Promise<string> {
  if (!SAFE_ID.test(jobId) || !SAFE_ARCHIVE_ID.test(archiveId)) throw new Error("The local recording archive id is invalid.");
  return path.join(recordingsRoot(), jobId, archiveId);
}

async function findLocalSegments(jobId: string, archiveId: string, expectedCount?: number): Promise<AudioSegmentMeta[]> {
  const directory = await archiveDirectory(jobId, archiveId);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    throw new Error("The local audio archive was not found on this PC.");
  }
  const files = names
    .map((name) => ({ name, match: /^audio-(\d{4})\.webm$/.exec(name) }))
    .filter((item): item is { name: string; match: RegExpExecArray } => item.match !== null)
    .map((item) => ({ ...item, segmentIndex: Number(item.match[1]) }))
    .sort((a, b) => a.segmentIndex - b.segmentIndex);
  if (expectedCount !== undefined && files.length !== expectedCount) {
    throw new Error(`The local archive has ${files.length} segment(s), but BoliNote expects ${expectedCount}.`);
  }
  const segments: AudioSegmentMeta[] = [];
  for (const file of files) {
    const absolutePath = path.join(directory, file.name);
    const info = await stat(absolutePath);
    if (!info.isFile() || info.size <= 0) continue;
    const hash = createHash("sha256");
    const bytes = await readFile(absolutePath);
    hash.update(bytes);
    segments.push({ segmentIndex: file.segmentIndex, filename: file.name, bytes: info.size, sha256: hash.digest("hex"), absolutePath });
  }
  if (segments.length === 0) throw new Error("No complete audio segments were found in the local archive.");
  return segments;
}
async function transcribeSegments(job: CompanionJob, archiveId: string, segments: AudioSegmentMeta[]): Promise<void> {
  for (const segment of segments) {
    await heartbeat(job.id);
    const audio = await readFile(segment.absolutePath);
    const form = new FormData();
    form.set("segmentIndex", String(segment.segmentIndex));
    form.set("segmentCount", String(segments.length));
    form.set("audio", new File([audio], segment.filename, { type: "audio/webm" }));
    await requestJson(`/api/companion/meetings/${job.id}/transcribe`, { method: "POST", body: form });
    publishStatus(`Transcribed audio segment ${segment.segmentIndex} of ${segments.length}`, false);
  }
  await heartbeat(job.id);
  const finished = await requestJson<{ ok: true; data?: { meeting?: { status?: string } } }>(`/api/companion/meetings/${job.id}/finish`, {
    method: "POST",
    body: JSON.stringify({}),
  });
  const resultStatus = finished.data?.meeting?.status;
  publishStatus(resultStatus === "ready"
    ? `Meeting complete. Original audio is saved locally in ${recordingsRoot()}.`
    : "Meeting analysis finished with an error. Review the BoliNote website.", false);
  void archiveId;
}

async function processExistingArchive(job: CompanionJob): Promise<void> {
  if (!job.localAudio?.archiveId) throw new Error("BoliNote did not provide a local archive id for this retry.");
  publishStatus("Retrying transcription from the local Windows archive", false);
  const segments = await findLocalSegments(job.id, job.localAudio.archiveId, job.localAudio.segmentCount);
  await transcribeSegments(job, job.localAudio.archiveId, segments);
}

async function processNewRecording(job: CompanionJob): Promise<void> {
  if (!audioCaptureReady) throw new MeetingJoinError("AUDIO_CAPTURE_NOT_ENABLED", "Enable Windows audio capture in the BoliNote Companion window before sending a meeting.");
  const archiveId = randomBytes(16).toString("hex");
  activeArchiveId = archiveId;
  const segments: AudioSegmentMeta[] = [];
  let session: BrowserSession | null = null;
  let recorderActive = false;
  let segmentIndex = 1;
  let recordingStartedAt = 0;
  let nextRotationAt = SEGMENT_LENGTH_MS;

  const activeHeartbeat = async () => heartbeat(job.id);
  try {
    await setJobStatus(job, "joining", "companion_joining", "Opening the provider's guest meeting page on this PC.");
    publishStatus(`Joining ${job.platform} meeting in the local browser`, false);
    session = await joinMeeting(
      job,
      async (_status, note) => {
        await setJobStatus(job, "waiting_for_admission", "waiting_for_admission", note);
        publishStatus("Waiting for the meeting host to admit BoliNote", false);
      },
      activeHeartbeat,
    );

    recordingStartedAt = Date.now();
    await startRecordingSegment(job.id, segmentIndex);
    recorderActive = true;
    await setJobStatus(job, "recording", "companion_recording_started", "Local audio capture is active on this Windows PC.");
    publishStatus("Recording meeting audio locally", true);

    await waitForMeetingEnd(
      session,
      async () => {
        await setJobStatus(job, "waiting_for_admission", "meeting_reconnecting", "The platform returned the companion to a lobby. Waiting for the host.");
        publishStatus("Waiting for the host to readmit the companion", true);
      },
      async () => {
        await setJobStatus(job, "recording", "recording_resumed", "The companion is back in the meeting.");
        publishStatus("Recording meeting audio locally", true);
      },
      activeHeartbeat,
      MAX_MEETING_MS,
      async (elapsedMs) => {
        if (elapsedMs < nextRotationAt) return;
        const meta = await stopRecordingSegment(job.id, segmentIndex);
        segments.push(meta);
        recorderActive = false;
        segmentIndex += 1;
        await startRecordingSegment(job.id, segmentIndex);
        recorderActive = true;
        nextRotationAt += SEGMENT_LENGTH_MS;
        publishStatus(`Recording locally · ${segments.length + 1} audio segments saved`, true);
      },
    );
  } catch (error) {
    if (recorderActive) {
      try {
        segments.push(await stopRecordingSegment(job.id, segmentIndex));
        recorderActive = false;
      } catch {
        // Preserve previously finalized segments if the current one failed.
      }
    }
    await session?.browser.close().catch(() => undefined);
    session = null;
    if (segments.length === 0) throw error;
    publishStatus("The meeting browser stopped; processing the audio already saved locally", true);
  }

  if (recorderActive) {
    segments.push(await stopRecordingSegment(job.id, segmentIndex));
    recorderActive = false;
  }
  await session?.browser.close().catch(() => undefined);
  if (segments.length === 0) throw new MeetingJoinError("EMPTY_RECORDING", "No audio was saved on this PC.");

  const durationSec = Math.max(1, Math.floor((Date.now() - recordingStartedAt) / 1_000));
  await setJobStatus(job, "transcribing", "companion_transcription_started", "Uploading audio segments to Groq through BoliNote; originals remain on this PC.");
  await uploadAudioMetadata(job, archiveId, segments, durationSec);
  await transcribeSegments(job, archiveId, segments);
}

async function runMeetingJob(job: CompanionJob): Promise<void> {
  activeJobId = job.id;
  activeArchiveId = null;
  busy = true;
  publishStatus(job.reuseAudio ? "Processing the existing local recording" : "Preparing the local meeting companion", job.reuseAudio);
  try {
    if (job.reuseAudio) await processExistingArchive(job);
    else await processNewRecording(job);
  } catch (error) {
    const err = error instanceof MeetingJoinError ? error : null;
    const code = err?.code || (error as ApiError | null)?.code || "COMPANION_JOB_FAILED";
    const message = error instanceof Error ? error.message : "The BoliNote companion could not finish this meeting.";
    if (deviceToken) {
      await setJobStatus(job, "failed", "companion_failed", message.slice(0, 450), code).catch(() => undefined);
    }
    publishStatus(`${message} Any completed recording segments remain on this PC.`, false);
  } finally {
    for (const writer of activeRecordings.values()) writer.stream.destroy();
    activeRecordings.clear();
    activeJobId = null;
    activeArchiveId = null;
    busy = false;
  }
}

async function agentLoop(): Promise<void> {
  if (agentStarted) return;
  agentStarted = true;
  while (!shuttingDown) {
    if (!deviceToken || !serverUrl) {
      await delay(POLL_INTERVAL_MS);
      continue;
    }
    try {
      await heartbeat(activeJobId ?? undefined);
      if (audioCaptureReady && !busy) {
        const response = await requestJson<{ ok: true; data?: { job?: CompanionJob | null } }>("/api/companion/jobs/claim", {
          method: "POST",
          body: JSON.stringify({}),
        });
        const job = response.data?.job;
        if (job) {
          void runMeetingJob(job);
          await delay(1_000);
          continue;
        }
      }
    } catch (error) {
      const status = (error as ApiError | null)?.status;
      if (status !== 401) publishStatus(error instanceof Error ? `Connection issue: ${error.message}` : "Connection issue with BoliNote", false);
    }
    await delay(POLL_INTERVAL_MS);
  }
  agentStarted = false;
}

function startAgentLoop(): void {
  if (!agentStarted) void agentLoop();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 780,
    height: 780,
    minWidth: 540,
    minHeight: 640,
    title: APP_TITLE,
    backgroundColor: "#070b17",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.removeMenu();
  mainWindow.webContents.on("render-process-gone", () => {
    audioCaptureReady = false;
    includeMicrophone = false;
    publishStatus("The companion window restarted. Re-enable audio capture to continue.", false);
  });
  mainWindow.on("close", (event) => {
    if (busy && !shuttingDown) {
      event.preventDefault();
      mainWindow?.minimize();
      publishStatus("Meeting in progress — the companion was minimized to protect the recording", true);
    }
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    audioCaptureReady = false;
    if (process.platform !== "darwin") app.quit();
  });
  await mainWindow.loadFile(path.join(app.getAppPath(), "renderer.html"));
}

function configureAudioCapture(): void {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const trusted = mainWindow && webContents === mainWindow.webContents;
    callback(Boolean(trusted && (permission === "media" || permission === "display-capture")));
  });

  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const trustedUrl = request.frame?.url.startsWith("file://") === true;
    if (!mainWindow || !trustedUrl) {
      callback(null);
      return;
    }
    void desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        if (!sources[0]) callback(null);
        else callback({ video: sources[0], audio: "loopback" });
      })
      .catch(() => callback(null));
  }, { useSystemPicker: false });
}

function configureIpc(): void {
  ipcMain.handle("state:get", (event) => {
    assertMainWindowSender(event.sender);
    return safeState();
  });
  ipcMain.handle("companion:pair", async (event, payload: { serverUrl?: unknown; code?: unknown }) => {
    assertMainWindowSender(event.sender);
    if (typeof payload?.serverUrl !== "string" || typeof payload?.code !== "string") return { ok: false, message: "Enter the BoliNote website address and one-time pairing code." };
    try {
      return await pairDevice(payload.serverUrl, payload.code);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "Pairing failed." };
    }
  });
  ipcMain.handle("companion:unpair", async (event) => {
    assertMainWindowSender(event.sender);
    return unpairDevice();
  });
  ipcMain.handle("capture:ready", (event, payload: { ready?: unknown; includeMicrophone?: unknown }) => {
    assertMainWindowSender(event.sender);
    audioCaptureReady = payload?.ready === true;
    includeMicrophone = audioCaptureReady && payload?.includeMicrophone === true;
    publishStatus(audioCaptureReady ? "Windows audio capture is enabled" : "Audio capture is disabled", false);
    if (audioCaptureReady) startAgentLoop();
    return { ok: true, state: safeState() };
  });
  ipcMain.handle("recording:open", async (event, payload: { jobId?: unknown; segmentIndex?: unknown }) => {
    assertMainWindowSender(event.sender);
    if (typeof payload?.jobId !== "string" || typeof payload.segmentIndex !== "number") throw new Error("Invalid recording request.");
    await openRecordingSegment(payload.jobId, payload.segmentIndex);
    return { ok: true };
  });
  ipcMain.handle("recording:chunk", async (event, payload: { jobId?: unknown; segmentIndex?: unknown; data?: unknown }) => {
    assertMainWindowSender(event.sender);
    if (typeof payload?.jobId !== "string" || typeof payload.segmentIndex !== "number" || !(payload.data instanceof Uint8Array)) throw new Error("Invalid recording chunk.");
    await writeRecordingChunk(payload.jobId, payload.segmentIndex, payload.data);
    return { ok: true };
  });
  ipcMain.handle("recording:close", async (event, payload: { jobId?: unknown; segmentIndex?: unknown }) => {
    assertMainWindowSender(event.sender);
    if (typeof payload?.jobId !== "string" || typeof payload.segmentIndex !== "number") throw new Error("Invalid recording close request.");
    return closeRecordingSegment(payload.jobId, payload.segmentIndex);
  });
  ipcMain.on("recorder:response", (event, payload: Record<string, unknown>) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || typeof payload.requestId !== "string") return;
    const resolve = pendingRecorderCommands.get(payload.requestId);
    if (!resolve) return;
    pendingRecorderCommands.delete(payload.requestId);
    resolve(payload);
  });
}

app.whenReady().then(async () => {
  app.setName(APP_TITLE);
  app.setAppUserModelId("ai.bolinote.companion");
  const browserPath = app.isPackaged
    ? path.join(process.resourcesPath, "browsers")
    : path.resolve(__dirname, "..", "browsers");
  process.env.PLAYWRIGHT_BROWSERS_PATH = browserPath;
  await mkdir(recordingsRoot(), { recursive: true });
  await loadLocalCredentials();
  configureAudioCapture();
  configureIpc();
  await createWindow();
  publishStatus(deviceToken ? "Paired — enable audio capture to receive meeting jobs" : "Not connected — pair this PC in BoliNote", false);
  startAgentLoop();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow();
});

app.on("before-quit", () => {
  shuttingDown = true;
  if (activeJobId) {
    const id = activeJobId;
    const segmentKeys = Array.from(activeRecordings.keys());
    for (const key of segmentKeys) {
      const writer = activeRecordings.get(key);
      writer?.stream.end();
    }
    if (deviceToken && serverUrl) {
      void requestJson(`/api/companion/jobs/${id}/status`, {
        method: "POST",
        body: JSON.stringify({ status: "failed", event: "companion_closed", errorCode: "COMPANION_CLOSED", note: "The companion was closed. Any complete local audio segments remain on this PC." }),
      }).catch(() => undefined);
    }
  }
});
