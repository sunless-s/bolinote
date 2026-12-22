/**
 * BoliNote unit tests for the pure logic layers (validation, storage,
 * formatting). Runs in Node with a mocked localStorage — no external API
 * calls, no browser required.
 *
 * Execute via: npm test  (scripts/run-tests.mjs compiles this file with tsc).
 */

import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  buildCorrectionPrompt,
  extractFirstJsonObject,
  MAX_AUDIO_BYTES,
  missingValueForOutputLanguage,
  parseLanguageMode,
  parseOutputLanguage,
  safeJsonParse,
  stripJsonFences,
  validateActionItem,
  validateAnalysis,
  validateAudioFile,
  NOT_MENTIONED,
} from "../lib/validation";
import {
  buildWhisperPrompt,
  forcedWhisperLanguage,
  GROQ_MAX_PROMPT_BYTES,
} from "../lib/groq-prompts";
import { liveRecognitionLanguage } from "../lib/live-transcript";
import {
  deleteMeeting,
  loadMeetings,
  loadSettings,
  MAX_STORED_MEETINGS,
  saveMeeting,
  saveSettings,
} from "../lib/storage";
import { formatBytes, formatDuration, meetingTitle, sanitizeFilename } from "../lib/format";
import {
  findFrames,
  framesDuration,
  parseFrameHeader,
  skipId3v2,
  splitMp3BySize,
} from "../lib/mp3-split";
import { detectPlatform, platformForHostname, validateMeetingUrl } from "../lib/bot-validation";
import { createWorkspaceToken, isSameSiteMutation, isWorkspaceToken, workspaceIdFromRequest, workspaceIdFromToken, WORKSPACE_COOKIE } from "../lib/workspace-auth";
import { ACCESS_COOKIE, createAccessSessionToken, verifyAccessPassword, verifyAccessSession } from "../lib/access-auth";
import { authenticateCompanionToken, claimPairingCode, createPairingCode, listCompanionDevices, normalizePairingCode, revokeCompanionDevice } from "../lib/companion-store";
import { claimNextCompanionJob, renewCompanionJob, updateCompanionJobStatus, releaseCompletedCompanionJob } from "../lib/companion-jobs";
import { classifyMeetingPage } from "../lib/bot-platform-state";
import {
  audioPath,
  botWorkerDir,
  botWorkerHeartbeatPath,
  createMeetingId,
  deleteMeeting as deleteBotMeeting,
  deleteServerAudio,
  isBotWorkerOnline,
  isMeetingCancelled,
  isSafeMeetingId,
  readRecord,
  recordServerAudioChoice,
  redactMeetingUrl,
  registerAudioFile,
  saveRecord,
} from "../lib/meeting-store";
import {
  buildDocumentBlocks,
  buildDocxParts,
  buildShareMessage,
  buildMeetingDocument,
  crc32,
  DOC_SECTIONS,
  meetingFileBase,
  storedDeflate,
  zipEntries,
  type MeetingDocumentInput,
} from "../lib/exporters";
import type { SavedMeeting } from "../lib/types";

/* ------------------------------------------------------------------ */
/* Mock localStorage                                                   */
/* ------------------------------------------------------------------ */

class MockStorage {
  private data = new Map<string, string>();
  failNextWrites = 0;

  get length(): number {
    return this.data.size;
  }
  key(index: number): string | null {
    return Array.from(this.data.keys())[index] ?? null;
  }
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.failNextWrites > 0) {
      this.failNextWrites -= 1;
      const err = new Error("QuotaExceededError: the quota has been exceeded.");
      err.name = "QuotaExceededError";
      throw err;
    }
    this.data.set(key, String(value));
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  clear(): void {
    this.data.clear();
  }
}

function withStorage<T>(mock: MockStorage, fn: () => T): T {
  (globalThis as { localStorage?: Storage }).localStorage =
    mock as unknown as Storage;
  try {
    return fn();
  } finally {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
}

const MEETINGS_KEY = "bolinote.meetings.v1";
const SETTINGS_KEY = "bolinote.settings.v1";

function makeMeeting(id: string, createdAt: number): SavedMeeting {
  return {
    id,
    createdAt,
    languageMode: "nepanglish",
    outputLanguage: "original",
    source: "recording",
    audioDurationSec: 120,
    result: {
      cleanedTranscript: `नमस्ते, यो ${id} बैठक हो।`,
      summary: "यो एउटा परीक्षण सारांश हो।",
      keyPoints: ["बजेटबारे छलफल भयो", "Deadline अर्को हप्ता"],
      actionItems: [
        { task: "प्रतिवेदन पठाउने", owner: "राम", deadline: "अर्को हप्ता" },
      ],
      baithakMinutes: "बैठकको विवरण\nबैठकको मिति: परीक्षण",
    },
  };
}


/* ------------------------------------------------------------------ */
/* Test runner                                                         */
/* ------------------------------------------------------------------ */

const tests: Array<{ name: string; fn: () => void | Promise<void> }> = [];
function test(name: string, fn: () => void | Promise<void>): void {
  tests.push({ name, fn });
}

/* ------------------------- validateAudioFile ---------------------- */

test("validateAudioFile accepts a valid MP3 under the size limit", () => {
  const r = validateAudioFile({ name: "meeting.mp3", type: "audio/mpeg", size: 1024 });
  assert.equal(r.ok, true);
});

test("validateAudioFile accepts webm with codec parameters in the MIME type", () => {
  const r = validateAudioFile({
    name: "rec.webm",
    type: "audio/webm;codecs=opus",
    size: 5 * 1024 * 1024,
  });
  assert.equal(r.ok, true);
});

test("validateAudioFile accepts files with empty type when extension matches", () => {
  const r = validateAudioFile({ name: "talk.wav", type: "", size: 2048 });
  assert.equal(r.ok, true);
});

test("validateAudioFile accepts ogg (Firefox recordings)", () => {
  const r = validateAudioFile({ name: "a.ogg", type: "audio/ogg", size: 10 });
  assert.equal(r.ok, true);
});

test("validateAudioFile rejects files over 25 MB with PAYLOAD_TOO_LARGE", () => {
  const r = validateAudioFile({
    name: "big.mp3",
    type: "audio/mpeg",
    size: MAX_AUDIO_BYTES + 1,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "PAYLOAD_TOO_LARGE");
});

test("validateAudioFile accepts exactly 25 MB", () => {
  const r = validateAudioFile({ name: "max.mp3", type: "audio/mpeg", size: MAX_AUDIO_BYTES });
  assert.equal(r.ok, true);
});

test("validateAudioFile rejects executables", () => {
  const r = validateAudioFile({
    name: "virus.exe",
    type: "application/x-msdownload",
    size: 100,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "UNSUPPORTED_FILE");
});

test("validateAudioFile rejects video files even with an audio-ish extension", () => {
  const r = validateAudioFile({ name: "clip.mp4", type: "video/mp4", size: 100 });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "UNSUPPORTED_FILE");
});

test("validateAudioFile rejects empty files", () => {
  const r = validateAudioFile({ name: "empty.mp3", type: "audio/mpeg", size: 0 });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "INVALID_REQUEST");
});

/* ------------------------- parseLanguageMode ---------------------- */

test("parseLanguageMode accepts the three valid modes", () => {
  assert.equal(parseLanguageMode("nepanglish"), "nepanglish");
  assert.equal(parseLanguageMode("nepali"), "nepali");
  assert.equal(parseLanguageMode("english"), "english");
});

test("parseLanguageMode rejects garbage", () => {
  assert.equal(parseLanguageMode("french"), null);
  assert.equal(parseLanguageMode(""), null);
  assert.equal(parseLanguageMode(null), null);
  assert.equal(parseLanguageMode(42), null);
  assert.equal(parseLanguageMode({}), null);
});

test("parseOutputLanguage accepts original, Nepali and English only", () => {
  assert.equal(parseOutputLanguage("original"), "original");
  assert.equal(parseOutputLanguage("nepali"), "nepali");
  assert.equal(parseOutputLanguage("english"), "english");
  assert.equal(parseOutputLanguage("French"), null);
  assert.equal(parseOutputLanguage(null), null);
});

test("missing-value placeholder follows the selected output language", () => {
  assert.equal(missingValueForOutputLanguage("nepali"), "उल्लेख नभएको");
  assert.equal(missingValueForOutputLanguage("original"), "उल्लेख नभएको");
  assert.equal(missingValueForOutputLanguage("english"), "Not mentioned");
});

test("Groq Whisper prompts stay below the provider UTF-8 byte limit", () => {
  for (const mode of ["nepanglish", "nepali", "english"] as const) {
    const promptBytes = Buffer.byteLength(buildWhisperPrompt(mode), "utf8");
    assert.ok(
      promptBytes < GROQ_MAX_PROMPT_BYTES,
      `${mode} prompt is ${promptBytes} bytes; limit is ${GROQ_MAX_PROMPT_BYTES}`,
    );
  }
});

test("Whisper language hints auto-detect Nepanglish and pin single languages", () => {
  assert.equal(forcedWhisperLanguage("nepanglish"), undefined);
  assert.equal(forcedWhisperLanguage("nepali"), "ne");
  assert.equal(forcedWhisperLanguage("english"), "en");
});

test("live preview language follows spoken language, not the output setting", () => {
  assert.equal(liveRecognitionLanguage("nepanglish"), "ne-NP");
  assert.equal(liveRecognitionLanguage("nepali"), "ne-NP");
  assert.equal(liveRecognitionLanguage("english"), "en-IN");
});

/* ------------------------- validateAnalysis ----------------------- */

const validAnalysisPayload = {
  cleanedTranscript: "नमस्ते, आजको बैठकमा बजेट छलफल भयो।",
  summary: "बजेटबारे छलफल भयो।",
  keyPoints: ["बजेट बढी", "नयाँ ग्राहक"],
  actionItems: [{ task: "प्रस्ताव पठाउने", owner: "सीता", deadline: "शुक्रबार" }],
  baithakMinutes: "बैठकको विवरण\n…",
};

test("validateAnalysis accepts a well-formed payload", () => {
  const r = validateAnalysis(validAnalysisPayload);
  assert.notEqual(r, null);
  assert.equal(r?.actionItems.length, 1);
});

test("validateAnalysis fills missing owner/deadline with the placeholder", () => {
  const r = validateAnalysis({
    ...validAnalysisPayload,
    actionItems: [{ task: "केही गर्ने" }],
  });
  assert.notEqual(r, null);
  assert.equal(r?.actionItems[0].owner, NOT_MENTIONED);
  assert.equal(r?.actionItems[0].deadline, NOT_MENTIONED);
});

test("validateAnalysis accepts the English missing-value placeholder", () => {
  const r = validateAnalysis(
    { ...validAnalysisPayload, actionItems: [{ task: "Prepare draft" }] },
    "Not mentioned",
  );
  assert.equal(r?.actionItems[0].owner, "Not mentioned");
  assert.equal(r?.actionItems[0].deadline, "Not mentioned");
});

test("validateAnalysis rejects missing required strings", () => {
  const withoutSummary: Record<string, unknown> = { ...validAnalysisPayload };
  delete withoutSummary.summary;
  assert.equal(validateAnalysis(withoutSummary), null);
  assert.equal(validateAnalysis({ ...validAnalysisPayload, summary: "   " }), null);
});

test("validateAnalysis rejects non-string key points", () => {
  assert.equal(validateAnalysis({ ...validAnalysisPayload, keyPoints: ["ok", 7] }), null);
  assert.equal(validateAnalysis({ ...validAnalysisPayload, keyPoints: "not-array" }), null);
});

test("validateAnalysis rejects action items without a task", () => {
  assert.equal(
    validateAnalysis({ ...validAnalysisPayload, actionItems: [{ owner: "राम" }] }),
    null,
  );
});

test("validateAnalysis allows empty actionItems and keyPoints arrays", () => {
  const r = validateAnalysis({ ...validAnalysisPayload, keyPoints: [], actionItems: [] });
  assert.notEqual(r, null);
  assert.equal(r?.actionItems.length, 0);
});

test("validateActionItem normalizes whitespace", () => {
  const r = validateActionItem({ task: "  काम गर्ने  ", owner: " राम ", deadline: " आज " });
  assert.deepEqual(r, { task: "काम गर्ने", owner: "राम", deadline: "आज" });
});

/* ------------------------- JSON helpers --------------------------- */

test("stripJsonFences removes markdown fences", () => {
  const fenced = '```json\n{"a":1}\n```';
  assert.equal(safeJsonParse(fenced) && (safeJsonParse(fenced) as { a: number }).a, 1);
  assert.equal(stripJsonFences(fenced), '{"a":1}');
  assert.equal(stripJsonFences('```plain\n{}\n```'), "{}");
});

test("safeJsonParse returns null on invalid JSON instead of throwing", () => {
  assert.equal(safeJsonParse("{not json"), null);
  assert.equal(safeJsonParse(""), null);
});

test("extractFirstJsonObject finds an object embedded in prose", () => {
  const raw = 'Sure! Here is the result: {"a": 1, "b": {"c": 2}} hope it helps';
  assert.deepEqual(extractFirstJsonObject(raw), { a: 1, b: { c: 2 } });
});

test("extractFirstJsonObject returns null when nothing parses", () => {
  assert.equal(extractFirstJsonObject("no json here"), null);
  assert.equal(extractFirstJsonObject('{"unbalanced": 1'), null);
  // Defensive: non-string input must not throw.
  assert.equal(extractFirstJsonObject(undefined as unknown as string), null);
});

test("buildCorrectionPrompt mentions the required schema", () => {
  const prompt = buildCorrectionPrompt("garbage output");
  assert.match(prompt, /cleanedTranscript/);
  assert.match(prompt, /baithakMinutes/);
  assert.match(prompt, /garbage output/);
});

/* ---------------------------- storage ----------------------------- */

test("saveMeeting + loadMeetings round-trip and sort newest first", () => {
  withStorage(new MockStorage(), () => {
    saveMeeting(makeMeeting("a", 1000));
    saveMeeting({ ...makeMeeting("b", 2000), outputLanguage: "english" });
    const loaded = loadMeetings();
    assert.equal(loaded.length, 2);
    assert.equal(loaded[0].id, "b");
    assert.equal(loaded[1].id, "a");
    assert.equal(loaded[0].outputLanguage, "english");
    assert.equal(loaded[1].outputLanguage, "original");
    assert.equal(loaded[0].result.actionItems[0].owner, "राम");
  });
});

test("loadMeetings returns [] on corrupted JSON", () => {
  const mock = new MockStorage();
  mock.setItem(MEETINGS_KEY, "{corrupt!!!");
  withStorage(mock, () => {
    assert.deepEqual(loadMeetings(), []);
  });
});

test("loadMeetings filters malformed entries and keeps valid ones", () => {
  const mock = new MockStorage();
  mock.setItem(
    MEETINGS_KEY,
    JSON.stringify([
      makeMeeting("good", 3000),
      { id: "bad", createdAt: 1 }, // no result
      "not-an-object",
      null,
    ]),
  );
  withStorage(mock, () => {
    const loaded = loadMeetings();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, "good");
  });
});

test("loadMeetings defaults older saved meetings to original output language", () => {
  const mock = new MockStorage();
  const legacy: Record<string, unknown> = { ...makeMeeting("legacy", 1000) };
  delete legacy.outputLanguage;
  mock.setItem(MEETINGS_KEY, JSON.stringify([legacy]));
  withStorage(mock, () => {
    assert.equal(loadMeetings()[0]?.outputLanguage, "original");
  });
});

test("loadMeetings rejects entries whose analysis is malformed", () => {
  const mock = new MockStorage();
  const broken = makeMeeting("broken", 1000);
  broken.result.summary = "";
  mock.setItem(MEETINGS_KEY, JSON.stringify([broken]));
  withStorage(mock, () => {
    assert.deepEqual(loadMeetings(), []);
  });
});

test("saveMeeting dedupes by id", () => {
  withStorage(new MockStorage(), () => {
    saveMeeting(makeMeeting("x", 1000));
    saveMeeting({ ...makeMeeting("x", 2000), result: { ...makeMeeting("x", 2000).result, summary: "updated" } });
    const loaded = loadMeetings();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].result.summary, "updated");
  });
});

test("saveMeeting caps history at MAX_STORED_MEETINGS", () => {
  withStorage(new MockStorage(), () => {
    for (let i = 0; i < MAX_STORED_MEETINGS + 5; i += 1) {
      saveMeeting(makeMeeting(`m${i}`, 1000 + i));
    }
    const loaded = loadMeetings();
    assert.equal(loaded.length, MAX_STORED_MEETINGS);
    assert.equal(loaded[0].id, `m${MAX_STORED_MEETINGS + 4}`); // newest kept
    assert.equal(loaded.some((m) => m.id === "m0"), false); // oldest evicted
  });
});

test("saveMeeting evicts older meetings when the first write hits quota", () => {
  const mock = new MockStorage();
  // Pre-populate 3 meetings directly.
  mock.setItem(
    MEETINGS_KEY,
    JSON.stringify([makeMeeting("old3", 3000), makeMeeting("old2", 2000), makeMeeting("old1", 1000)]),
  );
  mock.failNextWrites = 1; // the next setItem throws QuotaExceededError
  withStorage(mock, () => {
    const result = saveMeeting(makeMeeting("new", 4000));
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.meetings.length, 3); // oldest evicted to make room
      assert.equal(result.meetings[0].id, "new");
    }
    const loaded = loadMeetings();
    assert.equal(loaded.length, 3);
    assert.equal(loaded.some((m) => m.id === "old1"), false);
  });
});

test("saveMeeting reports QUOTA_EXCEEDED when even one meeting does not fit", () => {
  const mock = new MockStorage();
  mock.failNextWrites = 999; // every write fails
  withStorage(mock, () => {
    const result = saveMeeting(makeMeeting("huge", 1000));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "QUOTA_EXCEEDED");
  });
});

test("deleteMeeting removes only the targeted meeting", () => {
  withStorage(new MockStorage(), () => {
    saveMeeting(makeMeeting("a", 1000));
    saveMeeting(makeMeeting("b", 2000));
    const next = deleteMeeting("a");
    assert.equal(next.length, 1);
    assert.equal(next[0].id, "b");
    assert.equal(loadMeetings().length, 1);
  });
});

test("settings round-trip with fallbacks for malformed values", () => {
  withStorage(new MockStorage(), () => {
    saveSettings({ languageMode: "nepali", outputLanguage: "english", privacyDelete: false });
    assert.deepEqual(loadSettings(), {
      languageMode: "nepali",
      outputLanguage: "english",
      privacyDelete: false,
    });

    const mock = (globalThis as { localStorage: Storage }).localStorage;
    mock.setItem(SETTINGS_KEY, JSON.stringify({ languageMode: "klingon", outputLanguage: "French", privacyDelete: "yes" }));
    const fallback = loadSettings();
    assert.equal(fallback.languageMode, "nepanglish");
    assert.equal(fallback.outputLanguage, "original");
    assert.equal(fallback.privacyDelete, true);

    // Older settings records have no outputLanguage and retain original behavior.
    mock.setItem(SETTINGS_KEY, JSON.stringify({ languageMode: "english", privacyDelete: true }));
    assert.equal(loadSettings().outputLanguage, "original");

    mock.setItem(SETTINGS_KEY, "corrupt");
    assert.equal(loadSettings().languageMode, "nepanglish");
    assert.equal(loadSettings().outputLanguage, "original");
  });
});

test("storage degrades gracefully when localStorage is unavailable", () => {
  // No global localStorage at all (simulated private mode).
  assert.deepEqual(loadMeetings(), []);
  const result = saveMeeting(makeMeeting("z", 1));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, "UNAVAILABLE");
});

/* ---------------------------- formatting -------------------------- */

test("formatBytes humanizes sizes", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(25 * 1024 * 1024), "25.0 MB");
});

test("formatDuration renders mm:ss and h:mm:ss", () => {
  assert.equal(formatDuration(0), "00:00");
  assert.equal(formatDuration(65), "01:05");
  assert.equal(formatDuration(3665), "1:01:05");
  assert.equal(formatDuration(-5), "00:00");
});

test("meetingTitle and sanitizeFilename produce usable strings", () => {
  assert.match(meetingTitle(1733300000000), /^Meeting — /);
  assert.equal(sanitizeFilename("Hello World!!"), "hello-world");
  assert.equal(sanitizeFilename("???"), "bolinote");
});

/* ------------------------------------------------------------------ */
/* Document export                                                     */
/* ------------------------------------------------------------------ */

const docInput: MeetingDocumentInput = {
  title: "बैठक विवरण — Dec 4, 2026",
  createdAt: 1764842400000,
  languageModeName: "Nepanglish",
  languageModeHint: "Mixed Nepali + English (default)",
  sourceLabel: "Live recording",
  durationLabel: "32:14",
  analysis: {
    cleanedTranscript: "राम: नमस्ते।\nसीता: बजेट पास गर्नुपर्छ।",
    summary: "बैठकमा बजेटबारे छलफल भयो।",
    keyPoints: ["बजेट स्वीकृत", "Sprint starts Dec 20"],
    actionItems: [
      { task: "बजेट फाइल तयार गर्ने", owner: "सीता", deadline: "Dec 10" },
      { task: "", owner: "", deadline: "" },
    ],
    baithakMinutes: "बैठकको विवरण\nमिति: २०८२ मंसिर १९",
  },
};

test("buildDocumentBlocks keeps section order and drops empty sections", () => {
  const blocks = buildDocumentBlocks(docInput);
  const headings = blocks.filter((b) => b.kind === "heading").map((b) => (b as { text: string }).text);
  assert.deepEqual(headings, [
    DOC_SECTIONS.summary,
    DOC_SECTIONS.keyPoints,
    DOC_SECTIONS.actions,
    DOC_SECTIONS.minutes,
    DOC_SECTIONS.transcript,
  ]);
  assert.equal(blocks[0].kind, "title");

  const empty = buildDocumentBlocks({
    ...docInput,
    analysis: {
      cleanedTranscript: "",
      summary: "   ",
      keyPoints: [],
      actionItems: [{ task: "", owner: "", deadline: "" }],
      baithakMinutes: "",
    },
  });
  assert.equal(empty.filter((b) => b.kind === "heading").length, 0);
  assert.equal(empty.filter((b) => b.kind === "table").length, 0);
});

test("buildDocumentBlocks localizes export structure for selected output language", () => {
  const nepaliBlocks = buildDocumentBlocks({ ...docInput, outputLanguage: "nepali" });
  const nepaliHeadings = nepaliBlocks
    .filter((b) => b.kind === "heading")
    .map((b) => (b as { text: string }).text);
  assert.deepEqual(nepaliHeadings, [
    "१. बैठकको सारांश",
    "२. छलफलका मुख्य बुँदाहरू",
    "३. कार्यसूची र जिम्मेवारीहरू",
    "४. औपचारिक बैठक पुस्तिका",
    "५. संवादात्मक प्रतिलिपि",
  ]);
  const nepaliTable = nepaliBlocks.find((b) => b.kind === "table");
  assert.equal(nepaliTable?.kind, "table");
  if (nepaliTable?.kind === "table") {
    assert.deepEqual(nepaliTable.header, ["#", "कार्य", "जिम्मेवार व्यक्ति", "समयसीमा"]);
  }

  const englishHtml = buildMeetingDocument({ ...docInput, outputLanguage: "english" });
  assert.ok(englishHtml.includes('<html lang="en">'));
});

test("buildDocumentBlocks filters action items with no task", () => {
  const table = buildDocumentBlocks(docInput).find((b) => b.kind === "table") as {
    kind: "table";
    header: string[];
    rows: string[][];
  };
  assert.equal(table.rows.length, 1);
  assert.deepEqual(table.header, ["#", "Task", "Owner", "Deadline"]);
  assert.deepEqual(table.rows[0], ["1", "बजेट फाइल तयार गर्ने", "सीता", "Dec 10"]);
});

test("buildMeetingDocument is standalone, escaped and mobile-ready", () => {
  const html = buildMeetingDocument(docInput);
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes("बैठक विवरण"), "Devanagari title preserved");
  assert.ok(html.includes("<style>"), "styles inlined (no external CSS)");
  assert.ok(html.includes("@media print"), "print styles present");
  assert.ok(html.includes("@media (max-width: 640px)"), "mobile styles present");
  assert.ok(!html.includes("<script"), "no scripts in exported document");
  assert.ok(!/https?:\/\//.test(html.replace(/xmlns[^"]*"[^"]*"/g, "")), "no remote assets");
});

test("buildMeetingDocument escapes HTML injection from AI output", () => {
  const html = buildMeetingDocument({
    ...docInput,
    analysis: {
      ...docInput.analysis,
      summary: '<img src=x onerror="alert(1)"> & <b>bold</b>',
    },
  });
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
  assert.ok(html.includes("&amp;"));
});

test("buildDocxParts produces the required OOXML parts", () => {
  const parts = buildDocxParts(docInput);
  const names = parts.map((p) => p.name);
  for (const required of [
    "[Content_Types].xml",
    "_rels/.rels",
    "word/document.xml",
    "word/_rels/document.xml.rels",
    "word/styles.xml",
    "docProps/core.xml",
  ]) {
    assert.ok(names.includes(required), `missing part ${required}`);
  }
  const doc = parts.find((p) => p.name === "word/document.xml");
  assert.ok(doc && doc.xml.includes("<w:body>"));
  assert.ok(doc && doc.xml.includes("बैठक"));
  assert.ok(doc && doc.xml.includes("<w:tbl>"), "action items rendered as a table");
  const core = parts.find((p) => p.name === "docProps/core.xml");
  assert.ok(core && core.xml.includes("बैठक विवरण"), "title in document properties");
});

test("buildDocxParts escapes XML and strips illegal control characters", () => {
  const parts = buildDocxParts({
    ...docInput,
    analysis: { ...docInput.analysis, summary: 'A & B < C > D "quoted" \u0001done' },
  });
  const doc = parts.find((p) => p.name === "word/document.xml")!;
  assert.ok(doc.xml.includes("A &amp; B &lt; C &gt; D &quot;quoted&quot; done"));
  assert.ok(!/\u0001/.test(doc.xml));
});

test("crc32 matches the known reference value", () => {
  // "123456789" → 0xCBF43926 (standard CRC-32 check value)
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test("storedDeflate emits a valid stored-block stream", () => {
  const data = new TextEncoder().encode("hello bolinote");
  const out = storedDeflate(data);
  assert.equal(out.length, data.length + 5);
  assert.equal(out[0], 1, "final block flag");
  const len = out[1] | (out[2] << 8);
  assert.equal(len, data.length);
  assert.equal(out[3] ^ 0xff, out[1]);
  assert.equal(out[4] ^ 0xff, out[2]);
});

test("zipEntries writes a parseable local + central directory", async () => {
  const entries = [
    { name: "a.txt", data: new TextEncoder().encode("alpha") },
    { name: "dir/b.txt", data: new TextEncoder().encode("beta") },
  ];
  const zip = await zipEntries(entries);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50, "local header signature");
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50, "EOCD signature");
  assert.equal(view.getUint16(zip.length - 22 + 10, true), entries.length, "entry count");
});

test("meetingFileBase is filesystem-safe and stable", () => {
  const base = meetingFileBase(1764842400000);
  assert.match(base, /^bolinote-meeting-\d{4}-\d{2}-\d{2}-\d{4}$/);
  assert.equal(meetingFileBase(1764842400000), base);
  assert.equal(meetingFileBase(Number.NaN), "bolinote-meeting");
});

test("buildShareMessage produces a forwardable Nepali brief", () => {
  const meeting: SavedMeeting = {
    id: "m1",
    createdAt: Date.UTC(2026, 11, 4, 10, 0),
    languageMode: "nepanglish",
    outputLanguage: "original",
    source: "recording",
    audioDurationSec: 1934,
    result: docInput.analysis,
  };
  const msg = buildShareMessage(meeting);
  assert.ok(msg.includes("बैठक सारांश"));
  assert.ok(msg.includes("बैठकमा बजेटबारे छलफल भयो।"));
  assert.ok(msg.includes("1. बजेट स्वीकृत"));
  assert.ok(msg.includes("1. बजेट फाइल तयार गर्ने — सीता (Dec 10)"));
  assert.ok(msg.includes("32:14"));
  assert.ok(!msg.includes("undefined"));
  // The empty action item must not leak a blank bullet into the actions block
  const actionBlock = msg.split("【 कार्य जिम्मेवारी 】")[1].split("\n\n")[0];
  assert.equal(actionBlock.split("\n").filter((l) => /^\d+\. /.test(l)).length, 1);
});

test("buildShareMessage uses English labels for English-output meetings", () => {
  const msg = buildShareMessage({
    createdAt: Date.UTC(2026, 11, 4, 10, 0),
    languageMode: "nepanglish",
    outputLanguage: "english",
    result: {
      cleanedTranscript: "The budget was discussed.",
      summary: "The team discussed the budget.",
      keyPoints: ["Approve the draft"],
      actionItems: [{ task: "Prepare a proposal", owner: "Sam", deadline: "Friday" }],
      baithakMinutes: "Meeting details",
    },
  });
  assert.ok(msg.includes("📋 Meeting summary"));
  assert.ok(msg.includes("【 Summary 】"));
  assert.ok(msg.includes("【 Key points 】"));
  assert.ok(msg.includes("【 Action items 】"));
  assert.ok(msg.includes("— Prepared with BoliNote"));
  assert.ok(!msg.includes("बैठक सारांश"));
});

test("buildShareMessage tolerates a sparse analysis object", () => {
  const msg = buildShareMessage({
    createdAt: 0,
    languageMode: "nepali",
    result: {
      cleanedTranscript: "",
      summary: "",
      keyPoints: [],
      actionItems: [],
      baithakMinutes: "",
    },
  });
  assert.ok(msg.length > 0);
  assert.ok(!msg.includes("undefined"));
  assert.ok(!msg.includes("null"));
});

/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* MP3 frame splitting                                                 */
/* ------------------------------------------------------------------ */

/** Build a synthetic MPEG-1 Layer III 128 kbps 44.1 kHz frame (417 bytes). */
function mp3Frame(): Uint8Array {
  const frame = new Uint8Array(417);
  frame[0] = 0xff;
  frame[1] = 0xfb; // MPEG-1, Layer III, no CRC
  frame[2] = 0x90; // 128 kbps, 44.1 kHz, no padding
  frame[3] = 0x00; // stereo
  return frame;
}

/** Synthesize an MP3 of `count` frames. */
function mp3File(count: number, withId3 = false): Uint8Array {
  const base = withId3 ? 10 : 0;
  const out = new Uint8Array(count * 417 + base);
  if (withId3) {
    out.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0], 0); // "ID3" header, size 0
  }
  for (let i = 0; i < count; i += 1) {
    out.set(mp3Frame(), base + i * 417);
  }
  return out;
}

test("skipId3v2 reads the tag size", () => {
  const withTag = new Uint8Array(20);
  withTag.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 5], 0); // size 5
  assert.equal(skipId3v2(withTag), 15);
  assert.equal(skipId3v2(new Uint8Array([0xff, 0xfb, 0x90, 0])), 0);
  assert.equal(skipId3v2(new Uint8Array(2)), 0);
});

test("parseFrameHeader decodes a valid MPEG-1 Layer III frame", () => {
  const frame = parseFrameHeader(mp3Frame(), 0);
  assert.ok(frame);
  assert.equal(frame!.length, 417);
  assert.equal(frame!.sampleRate, 44100);
  assert.equal(frame!.samplesPerFrame, 1152);
  // 1152 / 44100 = 26.12 ms per frame
  assert.ok(Math.abs(frame!.samplesPerFrame / frame!.sampleRate - 0.0261) < 0.001);
});

test("parseFrameHeader rejects garbage and non-MP3", () => {
  assert.equal(parseFrameHeader(new Uint8Array([0x00, 0x00, 0x00, 0x00]), 0), null);
  assert.equal(parseFrameHeader(new Uint8Array([0xff, 0xff, 0xff, 0xff]), 0), null);
  // Valid sync but Layer II (layer bits = 2) → not MP3 frame
  const layer2 = mp3Frame();
  layer2[1] = 0xf5;
  assert.equal(parseFrameHeader(layer2, 0), null);
  assert.equal(parseFrameHeader(new Uint8Array(2), 0), null);
});

test("findFrames walks the whole file", () => {
  const file = mp3File(10, true);
  const frames = findFrames(file);
  assert.equal(frames.length, 10);
  assert.equal(frames[0].offset, 10);
  assert.equal(frames[9].offset, 10 + 9 * 417);
  assert.ok(Math.abs(framesDuration(frames) - 10 * 1152 / 44100) < 0.001);
});

test("splitMp3BySize returns a small file unchanged", () => {
  const file = mp3File(4);
  const result = splitMp3BySize(file, 100_000);
  assert.equal(result.chunks.length, 1);
  assert.equal(result.unchanged, true);
  assert.equal(result.chunks[0].data.length, file.length);
});

test("splitMp3BySize splits on frame boundaries without losing audio", () => {
  const file = mp3File(20);
  const maxBytes = 417 * 5 + 100; // fits 5 frames
  const result = splitMp3BySize(file, maxBytes);
  assert.equal(result.chunks.length, 4, "20 frames → 5 + 5 + 5 + 5");
  let totalBytes = 0;
  let totalDuration = 0;
  for (const chunk of result.chunks) {
    assert.ok(chunk.data.length <= maxBytes, "chunk under cap");
    assert.equal(chunk.data.length % 417, 0, "starts and ends on frame boundaries");
    // Each part must itself parse as a clean MP3.
    assert.equal(findFrames(chunk.data).length, chunk.data.length / 417);
    totalBytes += chunk.data.length;
    totalDuration += chunk.durationSec;
  }
  assert.equal(totalBytes, file.length, "no bytes lost");
  assert.ok(Math.abs(totalDuration - result.totalDurationSec) < 0.0001);
});

test("splitMp3BySize handles non-MP3 input safely", () => {
  const junk = new Uint8Array(5000).fill(0x41);
  const result = splitMp3BySize(junk, 1000);
  assert.equal(result.chunks.length, 1, "unparseable input is returned whole");
  assert.equal(result.unchanged, true);
  assert.equal(result.chunks[0].data.length, 5000);
});

/* ------------------------------------------------------------------ */
/* Self-hosted meeting platform validation + browser-state detection   */
/* ------------------------------------------------------------------ */

test("detectPlatform recognises supported provider hosts exactly", () => {
  assert.equal(detectPlatform("https://zoom.us/j/123456789?pwd=abc"), "zoom");
  assert.equal(detectPlatform("https://us02web.zoom.us/j/123"), "zoom");
  assert.equal(detectPlatform("https://meet.google.com/abc-defg-hij"), "meet");
  assert.equal(detectPlatform("https://teams.microsoft.com/l/meetup-join/19%3a..."), "teams");
  assert.equal(detectPlatform("https://teams.live.com/meet/abc"), "teams");
  assert.equal(detectPlatform("https://company.webex.com/meet/pr123"), "webex");
  assert.equal(detectPlatform("https://example.com/whatever"), "other");
  assert.equal(detectPlatform("not a URL"), "other");
});

test("platformForHostname blocks deceptive domains and allows real subdomains", () => {
  assert.equal(platformForHostname("zoom.us"), "zoom");
  assert.equal(platformForHostname("us02web.zoom.us"), "zoom");
  assert.equal(platformForHostname("zoom.us.attacker.example"), null);
  assert.equal(platformForHostname("notzoom.us"), null);
  assert.equal(platformForHostname("meet.google.com"), "meet");
  assert.equal(platformForHostname("meet.google.com.attacker.example"), null);
});

test("validateMeetingUrl accepts HTTPS links from the allowlist and redacts no data", () => {
  assert.equal(validateMeetingUrl("https://zoom.us/j/123?pwd=secret").ok, true);
  assert.equal(validateMeetingUrl("https://meet.google.com/abc-defg-hij").ok, true);
  assert.equal(validateMeetingUrl("https://teams.microsoft.com/l/meetup-join/abc").ok, true);
  assert.equal(validateMeetingUrl("https://company.webex.com/meet/abc").ok, true);
  assert.equal(validateMeetingUrl("http://zoom.us/j/123").ok, false);
  assert.equal(validateMeetingUrl("https://zoom.us.attacker.example/j/123").ok, false);
  assert.equal(validateMeetingUrl("https://example.com/zoom.us/j/123").ok, false);
  assert.equal(validateMeetingUrl("https://user:password@zoom.us/j/123").ok, false);
  assert.equal(validateMeetingUrl("not-a-link").ok, false);
  assert.equal(validateMeetingUrl(" ").ok, false);
});

test("classifyMeetingPage detects lobby, call end, active call, and provider errors", () => {
  assert.deepEqual(classifyMeetingPage("meet", "Asking to be let in", false), { kind: "waiting" });
  assert.deepEqual(classifyMeetingPage("teams", "You're in the lobby", false), { kind: "waiting" });
  assert.deepEqual(classifyMeetingPage("zoom", "This meeting has been ended by host", false), { kind: "ended" });
  assert.deepEqual(classifyMeetingPage("webex", "The meeting has ended", false), { kind: "ended" });
  assert.deepEqual(classifyMeetingPage("meet", "Chat panel says waiting for others", true), { kind: "in_call" });
  const captcha = classifyMeetingPage("zoom", "Please complete reCAPTCHA to continue", false);
  assert.equal(captcha.kind, "error");
  if (captcha.kind === "error") assert.equal(captcha.code, "PLATFORM_CHALLENGE");
  const auth = classifyMeetingPage("teams", "Sign in required to join this meeting", false);
  assert.equal(auth.kind, "error");
  if (auth.kind === "error") assert.equal(auth.code, "PLATFORM_LOGIN_REQUIRED");
  assert.deepEqual(classifyMeetingPage("zoom", "Loading meeting...", false), { kind: "unknown" });
});

/* ------------------------------------------------------------------ */
/* Workspace access and companion pairing                             */
/* ------------------------------------------------------------------ */

test("workspace capability is random, HttpOnly-cookie scoped, and origin checks reject cross-site mutations", () => {
  const env = process.env as unknown as Record<string, string | undefined>;
  const previousMode = env.NODE_ENV;
  const previousPassword = env.BOLINOTE_ACCESS_PASSWORD;
  env.NODE_ENV = "test";
  delete env.BOLINOTE_ACCESS_PASSWORD;
  try {
    const token = createWorkspaceToken();
    assert.equal(isWorkspaceToken(token), true);
    assert.equal(isWorkspaceToken("short"), false);
    assert.equal(workspaceIdFromToken(token).length, 64);
    const req = new Request("https://bolinote.example/api", {
      headers: { cookie: `${WORKSPACE_COOKIE}=${token}` },
    });
    assert.equal(workspaceIdFromRequest(req), workspaceIdFromToken(token));
    assert.equal(workspaceIdFromRequest(new Request("https://bolinote.example/api")), null);

    const sameOrigin = new Request("https://bolinote.example/api", {
      method: "POST",
      headers: { host: "bolinote.example", origin: "https://bolinote.example", "sec-fetch-site": "same-origin" },
    });
    const crossOrigin = new Request("https://bolinote.example/api", {
      method: "POST",
      headers: { host: "bolinote.example", origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    assert.equal(isSameSiteMutation(sameOrigin), true);
    assert.equal(isSameSiteMutation(crossOrigin), false);
  } finally {
    if (previousMode === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = previousMode;
    if (previousPassword === undefined) delete env.BOLINOTE_ACCESS_PASSWORD;
    else env.BOLINOTE_ACCESS_PASSWORD = previousPassword;
  }
});

test("production access password issues a signed session and fails closed without configuration", () => {
  const env = process.env as unknown as Record<string, string | undefined>;
  const previousMode = env.NODE_ENV;
  const previousPassword = env.BOLINOTE_ACCESS_PASSWORD;
  env.NODE_ENV = "production";
  try {
    delete env.BOLINOTE_ACCESS_PASSWORD;
    const noConfig = new Request("https://bolinote.example/api");
    assert.equal(verifyAccessSession(noConfig), false);

    env.BOLINOTE_ACCESS_PASSWORD = "unit-test-password-with-more-than-16-characters";
    assert.equal(verifyAccessPassword("unit-test-password-with-more-than-16-characters"), true);
    assert.equal(verifyAccessPassword("wrong-password"), false);
    const session = createAccessSessionToken();
    const req = new Request("https://bolinote.example/api", { headers: { cookie: `${ACCESS_COOKIE}=${session}` } });
    assert.equal(verifyAccessSession(req), true);
    const tampered = new Request("https://bolinote.example/api", { headers: { cookie: `${ACCESS_COOKIE}=${session}x` } });
    assert.equal(verifyAccessSession(tampered), false);
  } finally {
    if (previousMode === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = previousMode;
    if (previousPassword === undefined) delete env.BOLINOTE_ACCESS_PASSWORD;
    else env.BOLINOTE_ACCESS_PASSWORD = previousPassword;
  }
});

test("pairing codes are one-time, device tokens are hashed, and companion jobs are workspace-scoped", async () => {
  const previous = process.env.BOLINOTE_DATA_DIR;
  const tempDir = await mkdtemp(path.join(tmpdir(), "bolinote-companion-store-"));
  process.env.BOLINOTE_DATA_DIR = tempDir;
  const workspaceId = "a".repeat(64);
  try {
    const pairing = await createPairingCode(workspaceId);
    assert.match(pairing.code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{16}$/);
    assert.equal(normalizePairingCode(pairing.code.toLowerCase().replace(/(.{4})/g, "$1-"))?.length, 16);
    const claimed = await claimPairingCode(pairing.code);
    assert.notEqual(claimed, null);
    assert.equal(await claimPairingCode(pairing.code), null);
    assert.equal(claimed?.device.workspaceId, workspaceId);
    assert.notEqual(claimed?.device.tokenHash, claimed?.token);
    assert.equal((await authenticateCompanionToken(claimed!.token))?.id, claimed!.device.id);

    const id = createMeetingId();
    await saveRecord({
      id,
      ownerId: workspaceId,
      executionTarget: "companion",
      audioStorage: "companion",
      assignedDeviceId: null,
      claimedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: "queued",
      languageMode: "nepanglish",
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      platform: "meet",
      botName: "BoliNote Notetaker",
      joinAt: null,
      title: "Pairing test",
      audio: null,
      result: null,
      documents: {},
      error: null,
      events: [],
    });
    const job = await claimNextCompanionJob(workspaceId, claimed!.device.id);
    assert.equal(job?.id, id);
    assert.equal((await readRecord(id))?.status, "joining");
    assert.equal(await renewCompanionJob(id, workspaceId, claimed!.device.id), true);
    const recording = await updateCompanionJobStatus({
      id,
      workspaceId,
      deviceId: claimed!.device.id,
      status: "recording",
      event: "test_recording",
    });
    assert.equal(recording?.status, "recording");
    assert.equal((await listCompanionDevices(workspaceId)).length, 1);
    await releaseCompletedCompanionJob(id);
    assert.equal((await readRecord(id))?.assignedDeviceId, null);

    assert.equal(await revokeCompanionDevice(claimed!.device.id, workspaceId), true);
    assert.equal(await authenticateCompanionToken(claimed!.token), null);
    assert.equal((await listCompanionDevices(workspaceId)).length, 0);
  } finally {
    if (previous === undefined) delete process.env.BOLINOTE_DATA_DIR;
    else process.env.BOLINOTE_DATA_DIR = previous;
    await rm(tempDir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* Meeting-store safety                                                */
/* ------------------------------------------------------------------ */

test("isSafeMeetingId blocks path traversal", () => {
  assert.equal(isSafeMeetingId("mtgabc123xyz"), true);
  assert.equal(isSafeMeetingId("../etc/passwd"), false);
  assert.equal(isSafeMeetingId(".."), false);
  assert.equal(isSafeMeetingId("/absolute/path"), false);
  assert.equal(isSafeMeetingId("a/b"), false);
  assert.equal(isSafeMeetingId(""), false);
  assert.equal(isSafeMeetingId("short"), false); // < 6 chars
  assert.equal(isSafeMeetingId(null), false);
  assert.equal(isSafeMeetingId("mtg\u0000abc"), false);
});

test("createMeetingId is unique and safe", () => {
  const ids = new Set(Array.from({ length: 50 }, () => createMeetingId()));
  assert.equal(ids.size, 50);
  for (const id of ids) {
    assert.equal(isSafeMeetingId(id), true, id);
    assert.match(id, /^mtg[a-z0-9]{10,32}$/);
  }
});

test("redactMeetingUrl removes access codes", () => {
  const redacted = redactMeetingUrl("https://zoom.us/j/123456789?pwd=supersecret");
  assert.equal(redacted, "zoom.us/j/123456789");
  assert.ok(!redacted.includes("supersecret"));
  assert.equal(redactMeetingUrl("not a url"), "meeting link");
});

test("meeting jobs, audio and worker heartbeat persist on local disk", async () => {
  const previous = process.env.BOLINOTE_DATA_DIR;
  const tempDir = await mkdtemp(path.join(tmpdir(), "bolinote-bot-store-"));
  process.env.BOLINOTE_DATA_DIR = tempDir;
  try {
    const id = createMeetingId();
    const record = {
      id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: "queued" as const,
      languageMode: "nepanglish" as const,
      meetingUrl: "https://zoom.us/j/123456789?pwd=do-not-show",
      platform: "zoom",
      botName: "BoliNote Notetaker",
      joinAt: null,
      title: "Local test meeting",
      audio: null,
      result: null,
      documents: {},
      error: null,
      events: [],
    };
    await saveRecord(record);
    assert.equal((await readRecord(id))?.status, "queued");

    const bytes = Buffer.from("synthetic local audio data");
    await mkdir(path.dirname(audioPath(id, "audio.mp3")), { recursive: true });
    await writeFile(audioPath(id, "audio.mp3"), bytes);
    const meta = await registerAudioFile(id, "audio.mp3");
    assert.equal(meta.bytes, bytes.length);
    assert.match(meta.sha256, /^[a-f0-9]{64}$/);
    assert.equal((await readFile(audioPath(id, "audio.mp3"))).toString(), bytes.toString());
    const withServerAudio = await readRecord(id);
    assert.notEqual(withServerAudio, null);
    withServerAudio!.audio = meta;
    withServerAudio!.audioStorage = "server";
    withServerAudio!.audioExpiresAt = Date.now() + 60_000;
    await saveRecord(withServerAudio!);
    const choiceAt = Date.now();
    assert.equal(await recordServerAudioChoice(withServerAudio!, "save", choiceAt), true);
    const withChoice = await readRecord(id);
    assert.equal(withChoice?.audioChoice, "save");
    assert.equal(withChoice?.audioChoiceAt, choiceAt);
    const deletedAt = Date.now();
    assert.equal(await deleteServerAudio(withChoice!, "saved", deletedAt), true);
    const afterAudioDelete = await readRecord(id);
    assert.equal(afterAudioDelete?.audio, null);
    assert.equal(afterAudioDelete?.audioChoice, "save");
    assert.equal(afterAudioDelete?.audioDeletedAt, deletedAt);
    assert.equal(afterAudioDelete?.audioDeletionReason, "saved");
    await assert.rejects(readFile(audioPath(id, "audio.mp3")));

    await writeFile(audioPath(id, "audio.mp3"), bytes);
    const declineRecord = await readRecord(id);
    assert.notEqual(declineRecord, null);
    declineRecord!.audio = await registerAudioFile(id, "audio.mp3");
    declineRecord!.audioExpiresAt = Date.now() + 60_000;
    declineRecord!.audioChoice = null;
    declineRecord!.audioChoiceAt = null;
    declineRecord!.audioDeletedAt = null;
    declineRecord!.audioDeletionReason = null;
    await saveRecord(declineRecord!);
    assert.equal(await recordServerAudioChoice(declineRecord!, "decline"), true);
    assert.equal(await deleteServerAudio(declineRecord!, "declined"), true);
    const declined = await readRecord(id);
    assert.equal(declined?.audioChoice, "decline");
    assert.equal(declined?.audioDeletionReason, "declined");
    await assert.rejects(readFile(audioPath(id, "audio.mp3")));

    await mkdir(botWorkerDir(), { recursive: true });
    await writeFile(botWorkerHeartbeatPath(), JSON.stringify({
      at: Date.now(), healthy: true, workerId: "unit-test", currentMeetingId: null,
    }));
    assert.equal(await isBotWorkerOnline(), true);
    assert.equal(await isBotWorkerOnline(Date.now() + 31_000), false);

    assert.equal(await deleteBotMeeting(id), true);
    assert.equal(await readRecord(id), null);
    assert.equal(await isMeetingCancelled(id), true);
  } finally {
    if (previous === undefined) delete process.env.BOLINOTE_DATA_DIR;
    else process.env.BOLINOTE_DATA_DIR = previous;
    await rm(tempDir, { recursive: true, force: true });
  }
});

async function runTests(): Promise<void> {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (e) {
      failed += 1;
      console.error(`  ✗ ${name}`);
      console.error(e);
    }
  }

  console.log("");
  if (failed > 0) {
    console.error(`FAILED: ${failed} of ${tests.length} tests`);
    process.exitCode = 1;
  } else {
    console.log(`PASSED: all ${tests.length} tests`);
  }
}

void runTests();