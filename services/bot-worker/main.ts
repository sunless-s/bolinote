import { spawn, type ChildProcess } from "node:child_process";
import { access, chmod, mkdir, open, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Locator, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { classifyMeetingPage } from "../../lib/bot-platform-state";
import { processSavedMeeting, readPipelineConfig, type PipelineConfig } from "../../lib/bot-pipeline";
import {
  audioPath,
  botWorkerHeartbeatPath,
  dataRoot,
  deleteServerAudio,
  isMeetingCancelled,
  listRecords,
  meetingDir,
  readRecord,
  registerAudioFile,
  saveRecord,
  SERVER_AUDIO_RETENTION_HOURS,
  SERVER_AUDIO_RETENTION_MS,
  type BotJobStatus,
  type BotMeetingRecord,
} from "../../lib/meeting-store";
import { validateMeetingUrl, type MeetingPlatform } from "../../lib/bot-validation";

const WORKER_ID = `${process.env.HOSTNAME || "local"}-${process.pid}`;
const SCAN_INTERVAL_MS = positiveInt(process.env.BOT_WORKER_POLL_MS, 3_000, 500, 30_000);
const JOIN_TIMEOUT_MS = positiveInt(process.env.BOT_JOIN_TIMEOUT_SECONDS, 150, 30, 600) * 1_000;
const LOBBY_TIMEOUT_MS = positiveInt(process.env.BOT_LOBBY_TIMEOUT_MINUTES, 15, 1, 120) * 60_000;
const MAX_MEETING_MS = positiveInt(process.env.BOT_MAX_MEETING_MINUTES, 240, 5, 720) * 60_000;
const LOCK_STALE_MS = 90_000;
const CAPTURE_MIN_BYTES = 4_096;
const PULSE_SINK = process.env.BOT_PULSE_SINK?.trim() || "bolinote";

let stopping = false;
let currentMeetingId: string | null = null;
let inFlight = false;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let pipelineConfig: PipelineConfig | null = null;

function positiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(message: string, meetingId?: string): void {
  console.log(`[bolinote:bot-worker] ${message}${meetingId ? ` meeting=${meetingId}` : ""}`);
}

function events(record: BotMeetingRecord, name: string, note?: string): void {
  record.events.push({ at: Date.now(), name, ...(note ? { note } : {}) });
  if (record.events.length > 40) record.events = record.events.slice(-40);
}

async function runCommand(command: string, args: string[], timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => { stdout = (stdout + chunk.toString()).slice(-4_000); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4_000); });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`${command} failed (${code ?? "signal"}): ${stderr.trim().slice(-600)}`));
    });
  });
}

async function ensureAudioRuntime(): Promise<void> {
  if (process.platform !== "linux") {
    throw new Error("The self-hosted meeting worker requires Linux. Use the provided Docker Compose deployment.");
  }
  process.env.PULSE_SINK = PULSE_SINK;
  await runCommand("ffmpeg", ["-version"]);
  await runCommand("pulseaudio", ["--start", "--exit-idle-time=-1"]);
  await runCommand("pactl", ["info"]);

  const sinks = await runCommand("pactl", ["list", "short", "sinks"]);
  if (!sinks.split("\n").some((line) => line.split(/\s+/)[1] === PULSE_SINK)) {
    await runCommand("pactl", ["load-module", "module-null-sink", `sink_name=${PULSE_SINK}`, "sink_properties=device.description=BoliNote"]);
  }
  await runCommand("pactl", ["set-default-sink", PULSE_SINK]);
  await runCommand("pactl", ["set-default-source", `${PULSE_SINK}.monitor`]);

  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (executablePath) await access(executablePath);
}

async function writeHeartbeat(): Promise<void> {
  const file = botWorkerHeartbeatPath();
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o770 });
  // mkdir's mode is ignored when the directory already exists (as it does on
  // restart), so explicitly keep the shared app/worker directory traversable.
  await chmod(dir, 0o770);
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify({
    at: Date.now(), healthy: true, workerId: WORKER_ID, currentMeetingId,
  }), { encoding: "utf8", mode: 0o660 });
  await rename(tmp, file);
}

async function setStatus(id: string, status: BotJobStatus, name: string, note?: string): Promise<boolean> {
  if (await isMeetingCancelled(id)) return false;
  const record = await readRecord(id);
  if (!record) return false;
  record.status = status;
  record.error = null;
  events(record, name, note);
  await saveRecord(record);
  return true;
}

function targets(page: Page): Array<Page | Frame> {
  return [page, ...page.frames().filter((frame) => frame !== page.mainFrame())];
}

async function safeVisible(locator: Locator): Promise<boolean> {
  return locator.first().isVisible().catch(() => false);
}

async function clickFirst(
  page: Page,
  pattern: RegExp,
  roles: Array<"button" | "link"> = ["button", "link"],
): Promise<boolean> {
  for (const target of targets(page)) {
    for (const role of roles) {
      const locator = target.getByRole(role, { name: pattern }).first();
      if (!(await safeVisible(locator))) continue;
      const enabled = await locator.isEnabled().catch(() => false);
      if (!enabled) continue;
      try {
        await locator.click({ timeout: 5_000 });
        return true;
      } catch {
        // Continue trying exact visible controls in the next frame/role.
      }
    }
  }
  return false;
}

async function fillFirst(
  page: Page,
  candidates: (target: Page | Frame) => Locator[],
  value: string,
): Promise<boolean> {
  for (const target of targets(page)) {
    for (const locator of candidates(target)) {
      const field = locator.first();
      if (!(await safeVisible(field))) continue;
      const enabled = await field.isEnabled().catch(() => false);
      if (!enabled) continue;
      const current = await field.inputValue().catch(() => "");
      if (current.trim() === value) return false;
      await field.fill(value, { timeout: 5_000 }).catch(() => undefined);
      const next = await field.inputValue().catch(() => "");
      return next.trim() === value;
    }
  }
  return false;
}

function nameFields(target: Page | Frame): Locator[] {
  return [
    target.getByRole("textbox", { name: /^(?:your )?(?:name|display name)|enter (?:your )?name|name to display/i }),
    target.locator('input[autocomplete="name" i], input[name*="display-name" i], input[name*="name" i][type="text"], input[placeholder*="name" i]'),
  ];
}

function emailFields(target: Page | Frame): Locator[] {
  return [
    target.getByRole("textbox", { name: /^(?:your )?email(?: address)?$/i }),
    target.locator('input[type="email"], input[autocomplete="email"], input[name*="email" i]'),
  ];
}

function passcodeFields(target: Page | Frame): Locator[] {
  return [
    target.getByRole("textbox", { name: /passcode|meeting password|password/i }),
    target.locator('input[type="password"], input[placeholder*="passcode" i], input[name*="passcode" i]'),
  ];
}

async function visibleBodyText(page: Page): Promise<string> {
  const chunks: string[] = [];
  for (const target of targets(page)) {
    try {
      const text = await target.locator("body").innerText({ timeout: 1_500 });
      if (text) chunks.push(text.slice(0, 30_000));
    } catch {
      // A provider may replace/close an iframe while the call changes state.
    }
  }
  return chunks.join("\n").slice(0, 100_000);
}

/** Opt-in, local-only diagnostics for a failed join. Contents can include meeting details. */
async function saveJoinDebugSnapshot(page: Page, id: string): Promise<string> {
  const dir = meetingDir(id);
  await mkdir(dir, { recursive: true, mode: 0o770 });
  const screenshotPath = path.join(dir, "join-debug.png");
  const textPath = path.join(dir, "join-debug.txt");
  const pageOrigin = (() => {
    try {
      return new URL(page.url()).origin;
    } catch {
      return "unavailable";
    }
  })();
  const visibleText = (await visibleBodyText(page))
    .replace(/https?:\/\/[^\s)]+/gi, "[url]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/gi, "[meet-code]")
    .slice(0, 12_000);
  await writeFile(textPath, `Page origin: ${pageOrigin}\n\nVisible page text (truncated):\n${visibleText}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await page.screenshot({ path: screenshotPath, fullPage: true, timeout: 10_000 });
  return path.relative(dataRoot(), dir);
}

async function hasLeaveControl(page: Page, platform: MeetingPlatform): Promise<boolean> {
  const pattern = platform === "meet"
    ? /^(?:leave call|leave meeting|hang up)$/i
    : /^(?:leave meeting|leave call|leave|hang up|end call)$/i;
  for (const target of targets(page)) {
    const byRole = target.getByRole("button", { name: pattern }).first();
    if (await safeVisible(byRole)) return true;
    const byAttr = target.locator('button[aria-label*="leave" i], button[aria-label*="hang up" i]').first();
    if (await safeVisible(byAttr)) return true;
  }
  return false;
}

async function configureNameAndMedia(page: Page, record: BotMeetingRecord): Promise<boolean> {
  let changed = false;
  // Providers can show a device permission prompt before the display-name box.
  changed = (await clickFirst(page, /^(?:continue without (?:audio|microphone|camera|video)(?: and (?:camera|video))?|join without (?:audio|video)|continue as guest)$/i)) || changed;
  // Never transmit audio/video. If a preview toggle says the device is ON,
  // click it to turn it off. No microphone/camera permission is granted.
  changed = (await clickFirst(page, /^(?:mute|turn off microphone|turn off audio|turn off camera|stop video|turn off video)$/i)) || changed;
  changed = (await fillFirst(page, nameFields, record.botName || "BoliNote Notetaker")) || changed;
  const email = process.env.BOT_EMAIL?.trim();
  if (email) changed = (await fillFirst(page, emailFields, email)) || changed;

  let passcode = "";
  try {
    const parsed = new URL(record.meetingUrl);
    passcode = parsed.searchParams.get("pwd") || parsed.searchParams.get("passcode") || "";
  } catch {
    // Validation already checked this URL; retain defensive handling here.
  }
  if (passcode) changed = (await fillFirst(page, passcodeFields, passcode)) || changed;
  return changed;
}

async function providerStep(page: Page, record: BotMeetingRecord, platform: MeetingPlatform): Promise<boolean> {
  let changed = false;
  // Prefer the provider's browser path and decline device prompts. Never click
  // links that install/open desktop clients and never solve a human challenge.
  if (platform === "teams") {
    changed = (await clickFirst(page, /^(?:continue on this browser|join on the web instead|continue on web)$/i)) || changed;
  } else if (platform === "zoom") {
    changed = (await clickFirst(page, /^(?:join from (?:your )?browser|join from browser|join using browser)$/i)) || changed;
  } else if (platform === "webex") {
    changed = (await clickFirst(page, /^(?:join from (?:this |your )?browser|join using browser|use web app)$/i)) || changed;
  }
  changed = (await configureNameAndMedia(page, record)) || changed;
  return changed;
}

function joinButtonPattern(platform: MeetingPlatform): RegExp {
  if (platform === "meet") return /^(?:ask to join|join now|join)$/i;
  if (platform === "teams") return /^(?:join now|join meeting|join)$/i;
  if (platform === "zoom") return /^(?:join|join meeting|join now)$/i;
  return /^(?:join meeting|join as guest|join now|start meeting)$/i;
}

async function joinCall(
  getPage: () => Page,
  record: BotMeetingRecord,
  onStatus: (status: BotJobStatus, name: string, note?: string) => Promise<boolean>,
): Promise<void> {
  const validated = validateMeetingUrl(record.meetingUrl);
  if (!validated.ok || validated.platform !== record.platform) {
    throw new WorkerError("INVALID_MEETING_URL", "The saved meeting link is invalid or its provider does not match.");
  }
  const platform = validated.platform;
  await getPage().goto(validated.url, { waitUntil: "domcontentloaded", timeout: 60_000 });

  const started = Date.now();
  let lastProgress = started;
  let lastWaitingStatus = false;
  let waitingStartedAt: number | null = null;
  let joinClicks = 0;
  let nameWasSet = false;
  while (!stopping && Date.now() - started < JOIN_TIMEOUT_MS + LOBBY_TIMEOUT_MS) {
    const page = getPage();
    if (await isMeetingCancelled(record.id)) throw new WorkerError("CANCELLED", "The meeting folder was deleted.");
    if (page.isClosed()) throw new WorkerError("BROWSER_CLOSED", "The meeting browser closed before the call ended.");

    const text = await visibleBodyText(page);
    const leave = await hasLeaveControl(page, platform);
    const state = classifyMeetingPage(platform, text, leave);
    if (state.kind === "error") throw new WorkerError(state.code, state.message);
    if (state.kind === "ended") throw new WorkerError("MEETING_ENDED_EARLY", "The meeting ended before the bot was admitted.");
    if (state.kind === "in_call") return;

    if (state.kind === "waiting") {
      waitingStartedAt ??= Date.now();
      if (!lastWaitingStatus) {
        if (!(await onStatus("waiting_for_admission", "waiting_for_admission", "The host needs to admit the visible BoliNote participant."))) {
          throw new WorkerError("CANCELLED", "The meeting folder was deleted.");
        }
        lastWaitingStatus = true;
      }
      if (Date.now() - waitingStartedAt > LOBBY_TIMEOUT_MS) {
        throw new WorkerError("WAITING_ROOM_TIMEOUT", "The host did not admit the bot before the waiting-room timeout.");
      }
      await sleep(1_500);
      continue;
    }
    waitingStartedAt = null;
    lastWaitingStatus = false;

    const stepChanged = await providerStep(page, record, platform);
    if (stepChanged) lastProgress = Date.now();
    if (!nameWasSet && await fillFirst(page, nameFields, record.botName || "BoliNote Notetaker")) {
      nameWasSet = true;
      lastProgress = Date.now();
    }

    if (joinClicks < 3 && Date.now() - lastProgress > 2_000) {
      const clicked = await clickFirst(page, joinButtonPattern(platform));
      if (clicked) {
        joinClicks += 1;
        lastProgress = Date.now();
      }
    }

    if (Date.now() - lastProgress > JOIN_TIMEOUT_MS) {
      if (process.env.BOT_DEBUG_JOIN === "1") {
        try {
          const folder = await saveJoinDebugSnapshot(page, record.id);
          log(`join diagnostics saved locally under ${folder}`, record.id);
        } catch (error) {
          const name = error instanceof Error ? error.name : "UnknownError";
          log(`could not save join diagnostics (${name})`, record.id);
        }
      } else {
        log("Set BOT_DEBUG_JOIN=1 in .env.local and retry once to save a local join screenshot/text diagnostic.", record.id);
      }
      throw new WorkerError(
        "JOIN_CONTROLS_NOT_FOUND",
        "Could not complete the guest join flow. The link may be expired, browser joining may be disabled, or this meeting may require a signed-in account.",
      );
    }
    await sleep(1_500);
  }
  if (stopping) throw new WorkerError("WORKER_SHUTDOWN", "The bot worker is shutting down.");
  throw new WorkerError("JOIN_TIMEOUT", "The meeting page did not admit the bot before the join timeout.");
}

class WorkerError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WorkerError";
    this.code = code;
  }
}

interface AudioRecorder {
  child: ChildProcess;
  partialPath: string;
  stderr: string;
  startedAt: number;
}

async function startAudioRecorder(id: string): Promise<AudioRecorder> {
  const dir = meetingDir(id);
  const partialPath = path.join(dir, "audio.partial.mp3");
  const child = spawn("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-f", "pulse", "-i", `${PULSE_SINK}.monitor`,
    "-vn", "-ac", "2", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "96k",
    "-f", "mp3", partialPath,
  ], {
    env: { ...process.env, PULSE_SINK },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const recorder: AudioRecorder = { child, partialPath, stderr: "", startedAt: Date.now() };
  child.stderr?.on("data", (chunk: Buffer) => { recorder.stderr = (recorder.stderr + chunk.toString()).slice(-1_000); });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", (error) => reject(new WorkerError("AUDIO_CAPTURE_FAILED", `Could not start server audio capture (${error.name}).`)));
  });
  return recorder;
}

async function stopAudioRecorder(recorder: AudioRecorder | null): Promise<void> {
  if (!recorder || recorder.child.exitCode !== null || recorder.child.killed) return;
  const closed = new Promise<void>((resolve) => recorder.child.once("close", () => resolve()));
  recorder.child.kill("SIGINT");
  await Promise.race([closed, sleep(5_000)]);
  if (recorder.child.exitCode === null) {
    recorder.child.kill("SIGKILL");
    await Promise.race([closed, sleep(1_000)]);
  }
}

async function captureBytes(partialPath: string): Promise<number> {
  try {
    const info = await stat(partialPath);
    return info.isFile() ? info.size : 0;
  } catch {
    return 0;
  }
}

async function finalizeAudio(id: string, recorder: AudioRecorder | null, durationSeconds: number): Promise<boolean> {
  if (!recorder || await isMeetingCancelled(id)) return false;
  await stopAudioRecorder(recorder);
  const bytes = await captureBytes(recorder.partialPath);
  if (bytes < CAPTURE_MIN_BYTES) {
    await rm(recorder.partialPath, { force: true }).catch(() => undefined);
    return false;
  }
  const destination = audioPath(id, "audio.mp3");
  await rename(recorder.partialPath, destination);
  const record = await readRecord(id);
  if (!record || await isMeetingCancelled(id)) return false;
  record.audio = await registerAudioFile(id, "audio.mp3", "audio/mpeg");
  record.audioStorage = "server";
  record.audioExpiresAt = Date.now() + SERVER_AUDIO_RETENTION_MS;
  record.audioChoice = null;
  record.audioChoiceAt = null;
  record.audioDeletedAt = null;
  record.audioDeletionReason = null;
  record.durationSec = Math.max(1, Math.round(durationSeconds));
  events(record, "audio_saved", `${record.audio.bytes} bytes · sha256 ${record.audio.sha256.slice(0, 12)}…`);
  await saveRecord(record);
  return true;
}

function recordingNotice(record: BotMeetingRecord): string {
  if (record.languageMode === "nepali") {
    return "BoliNote Notetaker बैठकको अडियो रेकर्ड गरी बैठकका नोटहरू तयार गर्दैछ। सहमति नभए कृपया आयोजकलाई जानकारी दिनुहोस्।";
  }
  if (record.languageMode === "nepanglish") {
    return "BoliNote Notetaker is recording this meeting audio and preparing notes. If you do not consent, please tell the host.";
  }
  return "BoliNote Notetaker is recording this meeting audio and preparing notes. Please tell the host if you do not consent.";
}

async function sendRecordingNotice(page: Page, record: BotMeetingRecord): Promise<boolean> {
  const chat = /^(?:chat|open chat|show chat|chat with everyone|open meeting chat|messenger)$/i;
  const messageFields = (target: Page | Frame) => [
    target.getByRole("textbox", { name: /(?:chat )?message|type a message|send a message|message to everyone/i }),
    target.locator('textarea[placeholder*="message" i], [contenteditable="true"][data-placeholder*="message" i], [role="textbox"][contenteditable="true"]'),
  ];

  let field: Locator | null = null;
  for (const target of targets(page)) {
    for (const candidate of messageFields(target)) {
      if (await safeVisible(candidate)) {
        field = candidate.first();
        break;
      }
    }
    if (field) break;
  }
  if (!field) {
    await clickFirst(page, chat);
    await sleep(600);
    for (const target of targets(page)) {
      for (const candidate of messageFields(target)) {
        if (await safeVisible(candidate)) {
          field = candidate.first();
          break;
        }
      }
      if (field) break;
    }
  }
  if (!field) return false;

  try {
    await field.fill(recordingNotice(record), { timeout: 2_500 });
    for (const target of targets(page)) {
      const send = target.getByRole("button", { name: /^(?:send|send message)$/i }).first();
      if (await safeVisible(send) && await send.isEnabled().catch(() => false)) {
        await send.click({ timeout: 2_500 });
        return true;
      }
    }
    await field.press("Enter", { timeout: 2_500 });
    return true;
  } catch {
    // Chat APIs differ; the bot remains a visible participant and the UI asks
    // the meeting owner to notify attendees if the platform has no chat box.
    return false;
  }
}

async function getBrowserPage(): Promise<{
  browser: Awaited<ReturnType<typeof chromium.launch>>;
  page: Page;
  getActivePage: () => Page;
}> {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--disable-dev-shm-usage",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--window-size=1280,900",
    ],
    // Keep server API keys out of the browser process environment.
    env: {
      PATH: process.env.PATH || "/usr/bin:/bin",
      HOME: process.env.HOME || "/home/pwuser",
      LANG: "en_US.UTF-8",
      PULSE_SINK,
      ...(process.env.PULSE_SERVER ? { PULSE_SERVER: process.env.PULSE_SERVER } : {}),
      ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {}),
    },
  });
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1280, height: 900 },
    permissions: [],
    acceptDownloads: false,
  });
  let activePage = await context.newPage();
  activePage.setDefaultTimeout(5_000);
  activePage.setDefaultNavigationTimeout(45_000);
  // Pop-up pages from a provider's own browser-join flow remain in this context.
  context.on("page", (newPage: Page) => {
    activePage = newPage;
    newPage.setDefaultTimeout(5_000);
    newPage.setDefaultNavigationTimeout(45_000);
    void newPage.bringToFront().catch(() => undefined);
  });
  return { browser, page: activePage, getActivePage: () => activePage };
}

async function touchLock(lockPath: string): Promise<void> {
  const now = new Date();
  await utimes(lockPath, now, now).catch(() => undefined);
}

async function saveFailure(id: string, error: unknown, recorder: AudioRecorder | null, recordStartedAt: number | null): Promise<void> {
  if (await isMeetingCancelled(id)) return;
  if (recorder) {
    const duration = recordStartedAt ? Math.max(1, Math.floor((Date.now() - recordStartedAt) / 1_000)) : 0;
    await finalizeAudio(id, recorder, duration).catch(() => false);
  }
  if (await isMeetingCancelled(id)) return;
  const record = await readRecord(id);
  if (!record) return;
  const err = error instanceof WorkerError ? error : null;
  record.status = "failed";
  record.error = {
    code: err?.code || "BOT_WORKER_ERROR",
    message: err?.message || "The self-hosted bot worker failed. Check the server logs and retry.",
    at: Date.now(),
  };
  events(record, "failed", record.error.code);
  await saveRecord(record).catch(() => undefined);
  log(`job failed (${record.error.code})`, id);
}

async function runMeeting(id: string, lockPath: string): Promise<void> {
  let record = await readRecord(id);
  if (!record || await isMeetingCancelled(id)) return;

  let recorder: AudioRecorder | null = null;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  let recordStartedAt: number | null = null;
  let meetingEndedNormally = false;

  try {
    // A failed AI pass is retried from the existing local recording. Never
    // launch another bot/meeting session when audio is already archived.
    if (record.audio) {
      log("reprocessing saved audio", id);
      await processSavedMeeting(id, pipelineConfig ?? undefined);
      return;
    }

    if (!(await setStatus(id, "joining", "browser_starting"))) return;
    const session = await getBrowserPage();
    browser = session.browser;
    await joinCall(session.getActivePage, record, (status, name, note) => setStatus(id, status, name, note));
    if (await isMeetingCancelled(id)) return;

    const validated = validateMeetingUrl(record.meetingUrl);
    if (!validated.ok) throw new WorkerError("INVALID_MEETING_URL", "The meeting link is invalid.");
    const platform = validated.platform;
    recorder = await startAudioRecorder(id);
    recordStartedAt = recorder.startedAt;
    if (!(await setStatus(id, "recording", "recording_started", "Local audio capture active."))) return;
    log("recording started", id);
    const noticeSent = await sendRecordingNotice(session.getActivePage(), record);
    if (noticeSent) {
      const current = await readRecord(id);
      if (current && !(await isMeetingCancelled(id))) {
        events(current, "recording_notice_sent");
        await saveRecord(current);
      }
    }

    let lobbySince: number | null = null;
    while (!stopping && Date.now() - recordStartedAt <= MAX_MEETING_MS) {
      if (await isMeetingCancelled(id)) return;
      if (!(await readRecord(id))) return;
      await touchLock(lockPath);
      if (recorder.child.exitCode !== null || recorder.child.signalCode !== null) {
        throw new WorkerError("AUDIO_CAPTURE_FAILED", "The local audio capture process stopped unexpectedly.");
      }

      const activePage = session.getActivePage();
      const text = await visibleBodyText(activePage);
      const leave = await hasLeaveControl(activePage, platform);
      const state = classifyMeetingPage(platform, text, leave);
      if (state.kind === "ended") {
        meetingEndedNormally = true;
        break;
      }
      if (state.kind === "error") throw new WorkerError(state.code, state.message);
      if (state.kind === "waiting") {
        lobbySince ??= Date.now();
        await setStatus(id, "waiting_for_admission", "meeting_reconnecting", "The platform returned the bot to a lobby. Waiting for the host.");
        if (Date.now() - lobbySince > LOBBY_TIMEOUT_MS) {
          throw new WorkerError("WAITING_ROOM_TIMEOUT", "The bot remained in the waiting room too long.");
        }
      } else if (state.kind === "in_call") {
        lobbySince = null;
        const current = await readRecord(id);
        if (current && current.status !== "recording") {
          await setStatus(id, "recording", "recording_resumed", "The bot is back in the meeting.");
        }
      }
      await sleep(2_000);
    }

    if (!meetingEndedNormally) {
      if (stopping) throw new WorkerError("WORKER_SHUTDOWN", "The bot worker is shutting down; partial audio was saved if available.");
      throw new WorkerError("MAX_MEETING_DURATION", "The meeting reached the configured recording time limit.");
    }

    await stopAudioRecorder(recorder);
    const duration = Math.max(1, Math.floor((Date.now() - (recordStartedAt || Date.now())) / 1_000));
    const saved = await finalizeAudio(id, recorder, duration);
    recorder = null;
    if (!saved) throw new WorkerError("EMPTY_RECORDING", "No meeting audio was captured. The meeting may have blocked browser audio playback.");

    record = await readRecord(id);
    if (!record || await isMeetingCancelled(id)) return;
    events(record, "meeting_ended", `duration ${duration}s`);
    await saveRecord(record);
    log("meeting ended; processing server recording", id);
    await processSavedMeeting(id, pipelineConfig ?? undefined);
  } catch (error) {
    await saveFailure(id, error, recorder, recordStartedAt);
  } finally {
    if (recorder) await stopAudioRecorder(recorder).catch(() => undefined);
    await browser?.close().catch(() => undefined);
  }
}

async function processOne(id: string): Promise<void> {
  if (inFlight) return;
  const record = await readRecord(id);
  if (!record || await isMeetingCancelled(id)) return;
  const lockPath = path.join(meetingDir(id), "worker.lock");
  let lock;
  try {
    lock = await open(lockPath, "wx", 0o600);
    await lock.writeFile(JSON.stringify({ workerId: WORKER_ID, at: Date.now() }));
  } catch {
    return; // another worker owns the job, or an unreaped lock still exists
  } finally {
    await lock?.close().catch(() => undefined);
  }

  inFlight = true;
  currentMeetingId = id;
  await writeHeartbeat().catch(() => undefined);
  const lockTimer = setInterval(() => { void touchLock(lockPath); }, 15_000);
  try {
    await runMeeting(id, lockPath);
  } finally {
    clearInterval(lockTimer);
    await rm(lockPath, { force: true }).catch(() => undefined);
    currentMeetingId = null;
    inFlight = false;
    await writeHeartbeat().catch(() => undefined);
  }
}

async function scheduledToQueue(): Promise<void> {
  const records = await listRecords();
  const now = Date.now();
  for (const record of records) {
    if (record.status === "scheduled" && record.joinAt && Date.parse(record.joinAt) <= now) {
      record.status = "queued";
      events(record, "scheduled_job_queued");
      await saveRecord(record).catch(() => undefined);
    }
  }
}

async function cleanupExpiredServerAudio(now = Date.now()): Promise<void> {
  const records = await listRecords();
  const active: BotJobStatus[] = ["queued", "scheduled", "joining", "waiting_for_admission", "recording", "transcribing", "analyzing"];
  for (const record of records) {
    if (!record.audio || record.audioStorage === "companion" || active.includes(record.status)) continue;
    if (record.audioChoice === "save") {
      await deleteServerAudio(record, "saved", now).catch(() => undefined);
      continue;
    }
    if (record.audioChoice === "decline") {
      await deleteServerAudio(record, "declined", now).catch(() => undefined);
      continue;
    }
    if (!record.audioExpiresAt) {
      record.audioExpiresAt = now + SERVER_AUDIO_RETENTION_MS;
      events(record, "server_audio_retention_started", `Original server audio will be deleted after ${SERVER_AUDIO_RETENTION_HOURS} hours unless removed sooner.`);
      await saveRecord(record).catch(() => undefined);
      continue;
    }
    if (record.audioExpiresAt <= now) {
      await deleteServerAudio(record, "retention_expired", now).catch(() => undefined);
    }
  }
}

async function recoverStaleJobs(): Promise<void> {
  const records = await listRecords();
  const active: BotJobStatus[] = ["joining", "waiting_for_admission", "recording", "transcribing", "analyzing"];
  for (const record of records) {
    if ((record.executionTarget ?? "server") !== "server" || !active.includes(record.status)) continue;
    const lockPath = path.join(meetingDir(record.id), "worker.lock");
    let lockAge = Number.POSITIVE_INFINITY;
    try {
      lockAge = Date.now() - (await stat(lockPath)).mtimeMs;
    } catch {
      // A live status without a lock is an orphaned job.
    }
    if (lockAge < LOCK_STALE_MS) continue;
    await rm(lockPath, { force: true }).catch(() => undefined);
    if (await isMeetingCancelled(record.id)) continue;
    if (record.audio) {
      record.status = "queued";
      record.error = null;
      events(record, "worker_recovered_audio", "Resuming AI processing from the saved server recording.");
    } else {
      record.status = "failed";
      record.error = {
        code: "WORKER_RESTARTED",
        message: "The bot worker restarted before the recording completed. Retry to send a new bot.",
        at: Date.now(),
      };
      events(record, "worker_interrupted");
    }
    await saveRecord(record).catch(() => undefined);
  }
}

async function findNextJob(): Promise<string | null> {
  const records = await listRecords();
  const next = records
    .filter((record) => (record.executionTarget ?? "server") === "server" && (record.status === "queued" || (record.status === "scheduled" && record.joinAt && Date.parse(record.joinAt) <= Date.now())))
    .sort((a, b) => a.createdAt - b.createdAt)[0];
  return next?.id ?? null;
}

async function runWorker(): Promise<void> {
  process.umask(0o077);
  // A previous SIGKILL can leave a fresh-looking heartbeat behind. Do not let
  // the API accept work until this process has passed startup checks.
  await rm(botWorkerHeartbeatPath(), { force: true }).catch(() => undefined);
  pipelineConfig = readPipelineConfig();
  // Do not leave long-lived API secrets in the worker environment. The pipeline
  // receives them explicitly; spawned Chromium processes get an allowlisted env.
  delete process.env.GROQ_API_KEY;
  delete process.env.GEMINI_API_KEY;
  await ensureAudioRuntime();
  await recoverStaleJobs();
  await cleanupExpiredServerAudio();
  await writeHeartbeat();
  heartbeatTimer = setInterval(() => { void writeHeartbeat().catch(() => undefined); }, 5_000);
  log(`online; platform adapters: Zoom, Google Meet, Teams, Webex; data=${dataRoot()}`);

  let lastRecoveryAt = Date.now();
  let lastAudioCleanupAt = Date.now();
  while (!stopping) {
    await scheduledToQueue().catch(() => undefined);
    if (Date.now() - lastRecoveryAt > 30_000) {
      await recoverStaleJobs().catch(() => undefined);
      lastRecoveryAt = Date.now();
    }
    if (Date.now() - lastAudioCleanupAt > 60_000) {
      await cleanupExpiredServerAudio().catch(() => undefined);
      lastAudioCleanupAt = Date.now();
    }
    const nextId = inFlight ? null : await findNextJob().catch(() => null);
    if (nextId) await processOne(nextId);
    else await sleep(SCAN_INTERVAL_MS);
  }

  if (heartbeatTimer) clearInterval(heartbeatTimer);
  const heartbeatPath = botWorkerHeartbeatPath();
  await rm(heartbeatPath, { force: true }).catch(() => undefined);
  log("stopped");
}

process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

runWorker().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown startup failure";
  console.error(`[bolinote:bot-worker] startup failed: ${message}`);
  process.exitCode = 1;
});
