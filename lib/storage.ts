/**
 * localStorage persistence for BoliNote.
 *
 * Only meeting METADATA and results are stored — audio is never persisted.
 * All access is defensive: malformed data, private-mode failures and quota
 * errors degrade gracefully instead of crashing the app.
 */

import type { LanguageMode, MeetingSource, OutputLanguage, SavedMeeting } from "./types";
import {
  isNonEmptyString,
  isRecord,
  missingValueForOutputLanguage,
  parseLanguageMode,
  parseOutputLanguage,
  validateAnalysis,
} from "./validation";

const MEETINGS_KEY = "bolinote.meetings.v1";
const SETTINGS_KEY = "bolinote.settings.v1";

/** Keep the history bounded so we never blow the ~5 MB localStorage budget. */
export const MAX_STORED_MEETINGS = 20;

export interface AppSettings {
  languageMode: LanguageMode;
  outputLanguage: OutputLanguage;
  privacyDelete: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  languageMode: "nepanglish",
  outputLanguage: "original",
  privacyDelete: true,
};

function getStore(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    /* private mode / disabled storage */
  }
  return null;
}

function sanitizeMeeting(value: unknown): SavedMeeting | null {
  if (!isRecord(value)) return null;
  const { id, createdAt, languageMode, outputLanguage: rawOutputLanguage, source, audioDurationSec, result } = value;
  const outputLanguage = parseOutputLanguage(rawOutputLanguage) ?? "original";
  const analysis = validateAnalysis(result, missingValueForOutputLanguage(outputLanguage));
  if (!analysis) return null;
  if (!isNonEmptyString(id)) return null;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return null;
  const src: MeetingSource = source === "recording" ? "recording" : "upload";
  const dur =
    typeof audioDurationSec === "number" &&
    Number.isFinite(audioDurationSec) &&
    audioDurationSec >= 0
      ? audioDurationSec
      : undefined;
  return {
    id,
    createdAt,
    languageMode: parseLanguageMode(languageMode) ?? "nepanglish",
    outputLanguage,
    source: src,
    audioDurationSec: dur,
    result: analysis,
  };
}

/** Load and sanitize all stored meetings (newest first). Never throws. */
export function loadMeetings(): SavedMeeting[] {
  const store = getStore();
  if (!store) return [];
  try {
    const raw = store.getItem(MEETINGS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(sanitizeMeeting)
      .filter((m): m is SavedMeeting => m !== null)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, MAX_STORED_MEETINGS);
  } catch {
    return [];
  }
}

function writeMeetings(store: Storage, meetings: SavedMeeting[]): boolean {
  try {
    store.setItem(MEETINGS_KEY, JSON.stringify(meetings));
    return true;
  } catch {
    return false;
  }
}

export type SaveMeetingResult =
  | { ok: true; meetings: SavedMeeting[] }
  | { ok: false; error: "UNAVAILABLE" | "QUOTA_EXCEEDED"; meetings: SavedMeeting[] };

/**
 * Persist a meeting (deduped by id, newest first, bounded length).
 * On quota errors the oldest meetings are evicted and the write retried once.
 */
export function saveMeeting(meeting: SavedMeeting): SaveMeetingResult {
  const store = getStore();
  if (!store) return { ok: false, error: "UNAVAILABLE", meetings: [] };

  const existing = loadMeetings().filter((m) => m.id !== meeting.id);
  let next = [meeting, ...existing].slice(0, MAX_STORED_MEETINGS);

  if (writeMeetings(store, next)) return { ok: true, meetings: next };

  // Quota exceeded: evict from the oldest end until the write succeeds.
  while (next.length > 1 && !writeMeetings(store, (next = next.slice(0, -1)))) {
    /* keep evicting */
  }
  if (next.length <= 1) {
    // Even a single meeting does not fit (extremely long transcript) — fail honestly.
    return { ok: false, error: "QUOTA_EXCEEDED", meetings: existing };
  }
  return { ok: true, meetings: next };
}

/** Delete a meeting by id. Returns the remaining list. */
export function deleteMeeting(id: string): SavedMeeting[] {
  const store = getStore();
  if (!store) return [];
  const next = loadMeetings().filter((m) => m.id !== id);
  writeMeetings(store, next);
  return next;
}

/** Load app settings with fallbacks for missing/malformed values. */
export function loadSettings(): AppSettings {
  const store = getStore();
  if (!store) return { ...DEFAULT_SETTINGS };
  try {
    const raw = store.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_SETTINGS };
    return {
      languageMode: parseLanguageMode(parsed.languageMode) ?? DEFAULT_SETTINGS.languageMode,
      outputLanguage: parseOutputLanguage(parsed.outputLanguage) ?? DEFAULT_SETTINGS.outputLanguage,
      privacyDelete:
        typeof parsed.privacyDelete === "boolean"
          ? parsed.privacyDelete
          : DEFAULT_SETTINGS.privacyDelete,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** Persist app settings. Silently ignores storage failures. */
export function saveSettings(settings: AppSettings): void {
  const store = getStore();
  if (!store) return;
  try {
    store.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* non-fatal */
  }
}