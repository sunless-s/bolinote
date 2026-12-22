import type { MeetingPlatform } from "./bot-validation";

export type BrowserMeetingState =
  | { kind: "waiting" }
  | { kind: "in_call" }
  | { kind: "ended" }
  | { kind: "error"; code: string; message: string }
  | { kind: "unknown" };

const END_PATTERNS: Record<MeetingPlatform, RegExp[]> = {
  zoom: [/meeting has ended/i, /this meeting (?:was|has been) ended by (?:the )?host/i, /you have been removed from this meeting/i],
  meet: [/the call has ended/i, /you left the call/i, /meeting ended/i, /you were removed from the meeting/i],
  teams: [/the meeting has ended/i, /this call has ended/i, /you've been removed from the meeting/i, /the organizer ended the meeting/i],
  webex: [/the meeting has ended/i, /the host ended the meeting/i, /you have left the meeting/i, /you were removed from the meeting/i],
};

const WAIT_PATTERNS: Record<MeetingPlatform, RegExp[]> = {
  zoom: [/waiting room/i, /waiting for the host/i, /host will let you in/i, /the host has another meeting in progress/i],
  meet: [/asking to be let in/i, /waiting for the host/i, /someone in the call will let you in/i, /you'll join the call when someone lets you/i],
  teams: [/you're in the lobby/i, /waiting for someone to admit/i, /someone will let you in/i, /waiting for the organizer/i],
  webex: [/waiting for the host/i, /waiting in the lobby/i, /the host will let you in/i, /waiting to be admitted/i],
};

const ERRORS: Array<{ pattern: RegExp; code: string; message: string }> = [
  {
    pattern: /recaptcha|captcha|verify you are human|unusual traffic/i,
    code: "PLATFORM_CHALLENGE",
    message: "The meeting site requires human verification. BoliNote will not bypass it; use a guest-enabled meeting link or ask the host to admit the visible meeting bot.",
  },
  {
    pattern: /invalid passcode|incorrect passcode|wrong meeting password|invalid meeting password/i,
    code: "BAD_MEETING_CODE",
    message: "The meeting platform rejected the passcode. Check the meeting link or passcode and try again.",
  },
  {
    pattern: /only authenticated users can join|sign in to join|sign in required|you must sign in|anonymous users cannot join/i,
    code: "PLATFORM_LOGIN_REQUIRED",
    message: "This meeting requires a signed-in account. BoliNote only joins guest-enabled meetings.",
  },
  {
    pattern: /you have been removed|host denied your request|request to join was denied|not allowed to join|can't join this meeting/i,
    code: "MEETING_ACCESS_DENIED",
    message: "The host or meeting policy did not admit the bot. Ask the host to allow it, then retry.",
  },
];

/**
 * Classify visible meeting-page text and a visible in-call leave control.
 * Pure helper for browser-worker state transitions and tests.
 */
export function classifyMeetingPage(
  platform: MeetingPlatform,
  visibleText: string,
  hasLeaveControl: boolean,
): BrowserMeetingState {
  const text = visibleText.slice(0, 100_000);

  // A provider's terminal page can include lobby wording in help text; treat
  // an explicit end/removal message as higher priority than a waiting string.
  if (END_PATTERNS[platform].some((pattern) => pattern.test(text))) {
    return { kind: "ended" };
  }

  for (const error of ERRORS) {
    if (error.pattern.test(text)) {
      return { kind: "error", code: error.code, message: error.message };
    }
  }

  // The visible leave/hang-up control is stronger evidence than lobby words
  // left in a participant list or help panel inside an active call.
  if (hasLeaveControl) return { kind: "in_call" };
  if (WAIT_PATTERNS[platform].some((pattern) => pattern.test(text))) {
    return { kind: "waiting" };
  }
  return { kind: "unknown" };
}
