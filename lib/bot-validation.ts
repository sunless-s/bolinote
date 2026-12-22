/**
 * Strict validation for meeting links and scheduled join times.
 * This allowlist is used before a local browser worker navigates to a URL.
 */

export type MeetingPlatform = "zoom" | "meet" | "teams" | "webex";

const PLATFORM_DOMAINS: Record<MeetingPlatform, readonly string[]> = {
  zoom: ["zoom.us", "zoom.com", "zoomgov.com"],
  meet: ["meet.google.com"],
  teams: ["teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft"],
  webex: ["webex.com", "webex.us"],
};

function hostnameIsDomain(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === domain || host.endsWith(`.${domain}`);
}

/** Identify a platform from a parsed URL's hostname (never substring-match). */
export function platformForHostname(hostname: string): MeetingPlatform | null {
  for (const platform of Object.keys(PLATFORM_DOMAINS) as MeetingPlatform[]) {
    if (PLATFORM_DOMAINS[platform].some((domain) => hostnameIsDomain(hostname, domain))) {
      return platform;
    }
  }
  return null;
}

/** Detect a supported provider; malformed/unsupported URLs return `other`. */
export function detectPlatform(raw: string): MeetingPlatform | "other" {
  try {
    const parsed = new URL(raw);
    return platformForHostname(parsed.hostname) ?? "other";
  } catch {
    return "other";
  }
}

/** Validate a meeting link: must be HTTPS on an exact supported provider domain. */
export function validateMeetingUrl(raw: unknown):
  | { ok: true; url: string; platform: MeetingPlatform }
  | { ok: false; message: string } {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, message: "Paste the meeting link first." };
  }
  const trimmed = raw.trim();
  if (trimmed.length > 2000) {
    return { ok: false, message: "That meeting link is too long." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, message: "That does not look like a valid link. Copy the full meeting URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, message: "Meeting links must start with https://" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, message: "Do not put a username or password in the meeting-link address." };
  }
  const platform = platformForHostname(parsed.hostname);
  if (!platform) {
    return {
      ok: false,
      message: "Unsupported meeting link. Paste a Zoom, Google Meet, Microsoft Teams or Webex link.",
    };
  }
  return { ok: true, url: parsed.toString(), platform };
}

/** Validate an optional join time: ISO string, must not already be past. */
export function validateJoinAt(raw: unknown):
  | { ok: true; joinAt: string | null }
  | { ok: false; message: string } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, joinAt: null };
  if (typeof raw !== "string") return { ok: false, message: "joinAt must be an ISO date-time string." };
  const time = Date.parse(raw);
  if (Number.isNaN(time)) return { ok: false, message: "joinAt is not a valid date-time." };
  if (time < Date.now() - 60_000) {
    return { ok: false, message: "That join time has already passed. Pick a future time or join now." };
  }
  return { ok: true, joinAt: new Date(time).toISOString() };
}
