import { chromium, type Frame, type Locator, type Page } from "playwright-core";

export type LanguageMode = "nepali" | "english" | "nepanglish";
export type MeetingPlatform = "zoom" | "meet" | "teams" | "webex";

export interface CompanionJob {
  id: string;
  meetingUrl: string;
  platform: MeetingPlatform;
  languageMode: LanguageMode;
  botName: string;
  title: string;
  joinAt: string | null;
  reuseAudio: boolean;
  localAudio: { archiveId: string; filename: string; bytes: number; sha256: string; segmentCount: number } | null;
}

export class MeetingJoinError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "MeetingJoinError";
  }
}

export interface BrowserSession {
  browser: Awaited<ReturnType<typeof chromium.launch>>;
  getPage: () => Page;
  platform: MeetingPlatform;
}

const PLATFORM_DOMAINS: Record<MeetingPlatform, string[]> = {
  zoom: ["zoom.us", "zoom.com", "zoomgov.com"],
  meet: ["meet.google.com"],
  teams: ["teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft"],
  webex: ["webex.com", "webex.us"],
};

function validateUrl(job: CompanionJob): URL {
  let url: URL;
  try {
    url = new URL(job.meetingUrl);
  } catch {
    throw new MeetingJoinError("INVALID_MEETING_URL", "The meeting link is invalid.");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const supported = PLATFORM_DOMAINS[job.platform]?.some((domain) => host === domain || host.endsWith(`.${domain}`));
  if (url.protocol !== "https:" || !supported || url.username || url.password) {
    throw new MeetingJoinError("INVALID_MEETING_URL", "The meeting link is not an allowed HTTPS provider URL.");
  }
  return url;
}

const END_PATTERNS: Record<MeetingPlatform, RegExp[]> = {
  zoom: [/meeting has ended/i, /this meeting (?:was|has been) ended by (?:the )?host/i, /you have been removed from this meeting/i],
  meet: [/the call has ended/i, /you left the call/i, /meeting ended/i, /you were removed from the meeting/i],
  teams: [/the meeting has ended/i, /this call has ended/i, /you've been removed from the meeting/i, /the organizer ended the meeting/i],
  webex: [/the meeting has ended/i, /the host ended the meeting/i, /you have left the meeting/i, /you were removed from the meeting/i],
};
const WAIT_PATTERNS: Record<MeetingPlatform, RegExp[]> = {
  zoom: [/waiting room/i, /waiting for the host/i, /host will let you in/i],
  meet: [/asking to be let in/i, /waiting for the host/i, /someone in the call will let you in/i],
  teams: [/you're in the lobby/i, /waiting for someone to admit/i, /waiting for the organizer/i],
  webex: [/waiting for the host/i, /waiting in the lobby/i, /waiting to be admitted/i],
};
const ERROR_PATTERNS: Array<{ pattern: RegExp; code: string; message: string }> = [
  { pattern: /recaptcha|captcha|verify you are human|unusual traffic/i, code: "PLATFORM_CHALLENGE", message: "The meeting site requires human verification. BoliNote will not bypass it." },
  { pattern: /invalid passcode|incorrect passcode|wrong meeting password|invalid meeting password/i, code: "BAD_MEETING_CODE", message: "The meeting platform rejected the passcode. Check the link or passcode." },
  { pattern: /only authenticated users can join|sign in to join|sign in required|you must sign in|anonymous users cannot join/i, code: "PLATFORM_LOGIN_REQUIRED", message: "This meeting requires a signed-in account. The companion only joins guest-enabled meetings." },
  { pattern: /you have been removed|host denied your request|request to join was denied|not allowed to join|can't join this meeting/i, code: "MEETING_ACCESS_DENIED", message: "The host or meeting policy did not admit the companion." },
];

function classify(platform: MeetingPlatform, text: string, leaveControl: boolean): "waiting" | "in_call" | "ended" | { code: string; message: string } | "unknown" {
  const excerpt = text.slice(0, 100_000);
  if (END_PATTERNS[platform].some((pattern) => pattern.test(excerpt))) return "ended";
  const error = ERROR_PATTERNS.find((item) => item.pattern.test(excerpt));
  if (error) return { code: error.code, message: error.message };
  if (leaveControl) return "in_call";
  if (WAIT_PATTERNS[platform].some((pattern) => pattern.test(excerpt))) return "waiting";
  return "unknown";
}

function targets(page: Page): Array<Page | Frame> {
  return [page, ...page.frames().filter((frame) => frame !== page.mainFrame())];
}

async function safeVisible(locator: Locator): Promise<boolean> {
  return locator.first().isVisible().catch(() => false);
}

async function clickFirst(page: Page, pattern: RegExp, roles: Array<"button" | "link"> = ["button", "link"]): Promise<boolean> {
  for (const target of targets(page)) {
    for (const role of roles) {
      const locator = target.getByRole(role, { name: pattern }).first();
      if (!(await safeVisible(locator)) || !(await locator.isEnabled().catch(() => false))) continue;
      try {
        await locator.click({ timeout: 4_000 });
        return true;
      } catch {
        // Continue to another visible candidate.
      }
    }
  }
  return false;
}

async function fillFirst(page: Page, candidates: (target: Page | Frame) => Locator[], value: string): Promise<boolean> {
  for (const target of targets(page)) {
    for (const candidate of candidates(target)) {
      const field = candidate.first();
      if (!(await safeVisible(field)) || !(await field.isEnabled().catch(() => false))) continue;
      const current = await field.inputValue().catch(() => "");
      if (current.trim() === value) return false;
      await field.fill(value, { timeout: 4_000 }).catch(() => undefined);
      return (await field.inputValue().catch(() => "")).trim() === value;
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

function passcodeFields(target: Page | Frame): Locator[] {
  return [
    target.getByRole("textbox", { name: /passcode|meeting password|password/i }),
    target.locator('input[type="password"], input[placeholder*="passcode" i], input[name*="passcode" i]'),
  ];
}

async function visibleText(page: Page): Promise<string> {
  const chunks: string[] = [];
  for (const target of targets(page)) {
    try {
      const text = await target.locator("body").innerText({ timeout: 1_500 });
      if (text) chunks.push(text.slice(0, 30_000));
    } catch {
      // A provider can replace an iframe during state transitions.
    }
  }
  return chunks.join("\n").slice(0, 100_000);
}

async function hasLeaveControl(page: Page, platform: MeetingPlatform): Promise<boolean> {
  const pattern = platform === "meet"
    ? /^(?:leave call|leave meeting|hang up)$/i
    : /^(?:leave meeting|leave call|leave|hang up|end call)$/i;
  for (const target of targets(page)) {
    if (await safeVisible(target.getByRole("button", { name: pattern }).first())) return true;
    if (await safeVisible(target.locator('button[aria-label*="leave" i], button[aria-label*="hang up" i]').first())) return true;
  }
  return false;
}

async function providerStep(page: Page, job: CompanionJob): Promise<boolean> {
  let changed = false;
  if (job.platform === "teams") changed = (await clickFirst(page, /^(?:continue on this browser|join on the web instead|continue on web)$/i)) || changed;
  if (job.platform === "zoom") changed = (await clickFirst(page, /^(?:join from (?:your )?browser|join using browser)$/i)) || changed;
  if (job.platform === "webex") changed = (await clickFirst(page, /^(?:join from (?:this |your )?browser|join using browser|use web app)$/i)) || changed;
  changed = (await clickFirst(page, /^(?:continue without (?:audio|microphone|camera|video)(?: and (?:camera|video))?|join without (?:audio|video)|continue as guest)$/i)) || changed;
  // The companion doesn't publish microphone, camera, or screen content into the call.
  changed = (await clickFirst(page, /^(?:mute|turn off microphone|turn off audio|turn off camera|stop video|turn off video)$/i)) || changed;
  changed = (await fillFirst(page, nameFields, job.botName || "BoliNote Notetaker")) || changed;
  const url = validateUrl(job);
  const passcode = url.searchParams.get("pwd") || url.searchParams.get("passcode") || "";
  if (passcode) changed = (await fillFirst(page, passcodeFields, passcode)) || changed;
  return changed;
}

function joinPattern(platform: MeetingPlatform): RegExp {
  if (platform === "meet") return /^(?:ask to join|join now|join)$/i;
  if (platform === "teams") return /^(?:join now|join meeting|join)$/i;
  if (platform === "zoom") return /^(?:join|join meeting|join now)$/i;
  return /^(?:join meeting|join as guest|join now|start meeting)$/i;
}

export async function joinMeeting(
  job: CompanionJob,
  onStatus: (status: "waiting_for_admission", note: string) => Promise<void>,
  heartbeat: () => Promise<void>,
): Promise<BrowserSession> {
  const validated = validateUrl(job);
  const browser = await chromium.launch({
    headless: false,
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--window-size=1280,900",
    ],
  });
  try {
    const context = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1280, height: 900 },
      permissions: [],
      acceptDownloads: false,
    });
    let activePage = await context.newPage();
    activePage.setDefaultTimeout(5_000);
    activePage.setDefaultNavigationTimeout(45_000);
    context.on("page", (newPage) => {
      activePage = newPage;
      newPage.setDefaultTimeout(5_000);
      newPage.setDefaultNavigationTimeout(45_000);
      void newPage.bringToFront().catch(() => undefined);
    });
    await activePage.goto(validated.toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });

    const startedAt = Date.now();
    let lastProgress = startedAt;
    let lastHeartbeat = 0;
    let waitingSince: number | null = null;
    let waitingReported = false;
    let joinClicks = 0;
    while (Date.now() - startedAt < 15 * 60_000) {
      const page = activePage;
      if (page.isClosed()) throw new MeetingJoinError("BROWSER_CLOSED", "The meeting browser closed before admission.");
      const now = Date.now();
      if (now - lastHeartbeat >= 8_000) {
        await heartbeat();
        lastHeartbeat = now;
      }
      const text = await visibleText(page);
      const state = classify(job.platform, text, await hasLeaveControl(page, job.platform));
      if (state === "ended") throw new MeetingJoinError("MEETING_ENDED_EARLY", "The meeting ended before the companion joined.");
      if (typeof state === "object") throw new MeetingJoinError(state.code, state.message);
      if (state === "in_call") return { browser, getPage: () => activePage, platform: job.platform };
      if (state === "waiting") {
        waitingSince ??= now;
        if (!waitingReported) {
          await onStatus("waiting_for_admission", "The host needs to admit the visible BoliNote participant.");
          waitingReported = true;
        }
        if (now - waitingSince > 15 * 60_000) throw new MeetingJoinError("WAITING_ROOM_TIMEOUT", "The host did not admit the companion before the waiting-room timeout.");
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        continue;
      }
      waitingSince = null;
      waitingReported = false;
      if (await providerStep(page, job)) lastProgress = now;
      if (joinClicks < 3 && now - lastProgress > 2_000 && await clickFirst(page, joinPattern(job.platform))) {
        joinClicks += 1;
        lastProgress = now;
      }
      if (now - lastProgress > 150_000) {
        throw new MeetingJoinError("JOIN_CONTROLS_NOT_FOUND", "Could not complete the guest join flow. The link may be expired, browser joining may be disabled, or this meeting may require sign-in.");
      }
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
    throw new MeetingJoinError("JOIN_TIMEOUT", "The meeting page did not admit the companion before the join timeout.");
  } catch (error) {
    await browser.close().catch(() => undefined);
    if (error instanceof MeetingJoinError) throw error;
    throw new MeetingJoinError("BROWSER_JOIN_FAILED", error instanceof Error ? error.message.slice(0, 400) : "The meeting browser could not join.");
  }
}

export async function waitForMeetingEnd(
  session: BrowserSession,
  onWaiting: () => Promise<void>,
  onRecording: () => Promise<void>,
  heartbeat: () => Promise<void>,
  maxDurationMs: number,
  onTick?: (elapsedMs: number) => Promise<void>,
): Promise<void> {
  const startedAt = Date.now();
  let lastHeartbeat = 0;
  let waiting = false;
  while (Date.now() - startedAt < maxDurationMs) {
    const page = session.getPage();
    if (page.isClosed()) throw new MeetingJoinError("BROWSER_CLOSED", "The meeting browser closed during recording.");
    const now = Date.now();
    if (now - lastHeartbeat >= 8_000) {
      await heartbeat();
      lastHeartbeat = now;
    }
    const text = await visibleText(page);
    const state = classify(session.platform, text, await hasLeaveControl(page, session.platform));
    if (state === "ended") return;
    if (typeof state === "object") throw new MeetingJoinError(state.code, state.message);
    if (state === "waiting" && !waiting) {
      waiting = true;
      await onWaiting();
    } else if (state === "in_call" && waiting) {
      waiting = false;
      await onRecording();
    }
    await onTick?.(now - startedAt);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  // Reaching the configured limit is a normal stop; captured audio is still processed.
}
