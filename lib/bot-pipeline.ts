/**
 * Shared server-side pipeline for manual uploads and server-recorded meetings.
 * Server audio stays on disk and is transcribed in bounded MP3 chunks so a long
 * meeting is never loaded into RAM as one large buffer.
 */

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { readdir, rm, stat, mkdir } from "node:fs/promises";
import path from "node:path";
import {
  buildDocxPartsFromBlocks,
  buildDocumentBlocks,
  buildMeetingDocumentFromBlocks,
  packDocxParts,
  type MeetingDocumentInput,
} from "./exporters";
import { analyzeTranscript, ProviderFailure } from "./gemini";
import { transcribeAudio } from "./groq";
import {
  audioPath,
  documentBaseName,
  meetingDir,
  readRecord,
  saveDocument,
  saveRecord,
  saveResult,
  SERVER_AUDIO_RETENTION_MS,
  type BotMeetingRecord,
} from "./meeting-store";
import { splitMp3BySize } from "./mp3-split";
import { LANGUAGE_MODE_META, type LanguageMode } from "./types";

/** Groq's hard upload cap is 25 MB; leave headroom for multipart framing. */
export const MAX_TRANSCRIBE_CHUNK_BYTES = 24 * 1024 * 1024;

export interface PipelineConfig {
  groqApiKey: string;
  geminiApiKey: string;
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

/** Read AI credentials only on the server. Browser-worker API keys stay here. */
export function readPipelineConfig(): PipelineConfig {
  const groqApiKey = process.env.GROQ_API_KEY?.trim();
  const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
  const missing: string[] = [];
  if (!groqApiKey) missing.push("GROQ_API_KEY");
  if (!geminiApiKey) missing.push("GEMINI_API_KEY");
  if (missing.length > 0) {
    throw new ConfigurationError(
      `Meeting processing is not configured. Missing: ${missing.join(", ")}. Add them to .env.local and restart the server.`,
    );
  }
  return { groqApiKey: groqApiKey as string, geminiApiKey: geminiApiKey as string };
}

export function isBotConfigured(): boolean {
  try {
    readPipelineConfig();
    return true;
  } catch {
    return false;
  }
}

const safeLog = (scope: string, e: unknown): void => {
  const name = e instanceof Error ? e.name : "UnknownError";
  const code = (e as { status?: number } | null)?.status;
  console.error(`[bolinote:${scope}]`, name, typeof code === "number" ? `http=${code}` : "");
};

function pushEvent(record: BotMeetingRecord, name: string, note?: string): void {
  record.events.push({ at: Date.now(), name, ...(note ? { note } : {}) });
  if (record.events.length > 40) record.events = record.events.slice(-40);
}

function fail(record: BotMeetingRecord, code: string, message: string): BotMeetingRecord {
  record.status = "failed";
  record.error = { code, message, at: Date.now() };
  pushEvent(record, "failed", code);
  return record;
}

export function titleFromRecord(record: BotMeetingRecord): string {
  return (
    record.title?.trim() ||
    `Meeting — ${new Date(record.createdAt).toLocaleDateString("en-GB", { dateStyle: "long" })}`
  );
}

/** Build the shared document input for a finished bot meeting. */
export function documentInputFromRecord(
  record: BotMeetingRecord,
  languageMode: LanguageMode = record.languageMode,
): MeetingDocumentInput | null {
  if (!record.result) return null;
  const meta = LANGUAGE_MODE_META[languageMode];
  return {
    title: titleFromRecord(record),
    createdAt: record.createdAt,
    languageModeName: meta.name,
    languageModeHint: meta.hint,
    sourceLabel: `${record.executionTarget === "companion" ? "Windows companion" : "Server-hosted meeting bot"} · ${record.platform}`,
    durationLabel: formatDurationLabel(record.durationSec),
    analysis: record.result.analysis,
  };
}

function formatDurationLabel(totalSeconds?: number): string | undefined {
  if (!totalSeconds || !Number.isFinite(totalSeconds) || totalSeconds <= 0) return undefined;
  const secs = Math.round(totalSeconds);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Generate and write the .docx + .html documents for a finished record. */
export async function generateDocuments(record: BotMeetingRecord): Promise<void> {
  const input = documentInputFromRecord(record);
  if (!input) return;
  const blocks = buildDocumentBlocks(input);
  const base = documentBaseName(record);
  const docxParts = buildDocxPartsFromBlocks(blocks, input.title, input.createdAt);
  const docxBytes = await packDocxParts(docxParts);
  record.documents.docx = await saveDocument(record.id, base, "docx", docxBytes);
  const html = buildMeetingDocumentFromBlocks(blocks, input.title);
  record.documents.html = await saveDocument(record.id, base, "html", html);
  pushEvent(record, "documents_written", `${base}.docx, ${base}.html`);
}

export interface TranscribeBufferResult {
  transcript: string;
  durationSec: number;
  chunkCount: number;
}

/** Split long MP3s on frame boundaries so every Groq request stays under 24 MiB. */
export async function transcribeBuffer(
  audio: Buffer,
  filename: string,
  contentType: string,
  languageMode: LanguageMode,
  groqApiKey: string,
): Promise<TranscribeBufferResult> {
  const bytes = new Uint8Array(audio.byteLength);
  bytes.set(audio);
  const isMp3 = /\.mp3$/i.test(filename) || contentType.includes("mpeg");
  const split = isMp3
    ? splitMp3BySize(bytes, MAX_TRANSCRIBE_CHUNK_BYTES)
    : {
        chunks: [{ data: bytes, durationSec: 0, startOffset: 0 }],
        totalDurationSec: 0,
        unchanged: true,
      };

  const parts: string[] = [];
  for (let i = 0; i < split.chunks.length; i += 1) {
    const chunk = split.chunks[i];
    const partName = split.chunks.length > 1
      ? filename.replace(/(\.mp3)$/i, `-part${i + 1}$1`)
      : filename;
    const partBytes = new Uint8Array(chunk.data.byteLength);
    partBytes.set(chunk.data);
    const file = new File([partBytes], partName, { type: contentType });
    const { transcript } = await transcribeAudio({ apiKey: groqApiKey, file, languageMode });
    const text = transcript.trim();
    if (text) parts.push(text);
  }

  return {
    transcript: parts.join("\n\n"),
    durationSec: split.totalDurationSec,
    chunkCount: split.chunks.length,
  };
}

async function runFfmpegSegmenter(sourcePath: string, outputPattern: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
      "-i", sourcePath,
      "-map", "0:a:0", "-vn", "-c:a", "copy",
      "-f", "segment", "-segment_time", "300", "-reset_timestamps", "1",
      "-segment_format", "mp3", outputPattern,
    ], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error("Splitting the server recording timed out."));
    }, 10 * 60_000);
    child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-2_000); });
    child.once("error", (error) => finish(new Error(`Could not start FFmpeg to split the server recording (${error.name}).`)));
    child.once("close", (code) => {
      if (code === 0) finish();
      else finish(new Error(`FFmpeg could not split the server recording (${code ?? "signal"}): ${stderr.trim()}`));
    });
  });
}

async function transcriptionPartPaths(
  meetingId: string,
  sourcePath: string,
): Promise<{ paths: string[]; temporaryDirectory: string | null }> {
  const source = await stat(sourcePath);
  if (!source.isFile() || source.size <= 0) throw new Error("The saved recording is empty.");
  if (source.size <= MAX_TRANSCRIBE_CHUNK_BYTES) return { paths: [sourcePath], temporaryDirectory: null };

  const temporaryDirectory = path.join(meetingDir(meetingId), `.transcribe-${process.pid}-${Date.now()}`);
  await mkdir(temporaryDirectory, { recursive: true, mode: 0o700 });
  try {
    await runFfmpegSegmenter(sourcePath, path.join(temporaryDirectory, "part-%04d.mp3"));
    const names = (await readdir(temporaryDirectory))
      .filter((name) => /^part-\d{4}\.mp3$/.test(name))
      .sort();
    if (names.length === 0) throw new Error("FFmpeg did not produce any transcription segments.");
    const paths = names.map((name) => path.join(temporaryDirectory, name));
    for (const partPath of paths) {
      const info = await stat(partPath);
      if (!info.isFile() || info.size <= 0 || info.size > MAX_TRANSCRIBE_CHUNK_BYTES) {
        throw new Error("A server audio segment is empty or exceeds the safe 24 MiB transcription limit.");
      }
    }
    return { paths, temporaryDirectory };
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Server-worker entry point. The original stays on disk for optional download,
 * while large recordings are split and sent to Groq one bounded segment at a time.
 */
export async function processSavedMeeting(
  meetingId: string,
  config?: PipelineConfig,
): Promise<BotMeetingRecord | null> {
  const record = await readRecord(meetingId);
  if (!record) return null;
  if (record.status === "ready") return record;
  if (record.status === "transcribing" || record.status === "analyzing") return record;

  if (!record.audio) {
    return saveRecord(fail(record, "NO_AUDIO", "No saved recording was found. Retry the bot join."));
  }

  let cfg: PipelineConfig;
  try {
    cfg = config ?? readPipelineConfig();
  } catch (e) {
    const message = e instanceof Error ? e.message : "Meeting processing is not configured.";
    return saveRecord(fail(record, "CONFIGURATION_ERROR", message));
  }

  const startedAt = Date.now();
  const sourcePath = audioPath(record.id, record.audio.filename);
  let temporaryDirectory: string | null = null;
  try {
    record.error = null;
    record.status = "transcribing";
    pushEvent(record, "transcribe_started", `${record.audio.bytes} bytes; disk-backed, chunked upload`);
    await saveRecord(record);
    const parts = await transcriptionPartPaths(record.id, sourcePath);
    temporaryDirectory = parts.temporaryDirectory;
    const transcripts: string[] = [];

    for (let index = 0; index < parts.paths.length; index += 1) {
      const bytes = await readFile(parts.paths[index]);
      const file = new File([new Uint8Array(bytes)], path.basename(parts.paths[index]), { type: "audio/mpeg" });
      const result = await transcribeAudio({ apiKey: cfg.groqApiKey, file, languageMode: record.languageMode });
      const transcript = result.transcript.trim();
      if (transcript) transcripts.push(transcript);
      pushEvent(record, "transcribe_part_done", `part ${index + 1}/${parts.paths.length} · ${transcript.length} chars`);
      await saveRecord(record);
    }

    const transcript = transcripts.join("\n\n");
    pushEvent(record, "transcribe_done", `${transcript.length} chars, ${parts.paths.length} disk-backed part(s)`);
    await saveRecord(record);
    return await finishFromTranscript(record, transcript, cfg, startedAt);
  } catch (error) {
    safeLog("bot-pipeline", error);
    return saveRecord(fail(record, ...mapPipelineError(error)));
  } finally {
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Complete the shared Gemini + document stages from a server-held transcript. */
export async function finishFromTranscript(
  record: BotMeetingRecord,
  transcript: string,
  cfg: PipelineConfig,
  startedAt = Date.now(),
): Promise<BotMeetingRecord> {
  const normalizedTranscript = transcript.trim();
  if (!normalizedTranscript) {
    return saveRecord(fail(record, "EMPTY_TRANSCRIPT", "No speech was detected in the meeting recording."));
  }

  try {
    record.error = null;
    record.status = "analyzing";
    pushEvent(record, "analyze_started");
    await saveRecord(record);
    const analysis = await analyzeTranscript({
      apiKey: cfg.geminiApiKey,
      transcript: normalizedTranscript,
      languageMode: record.languageMode,
    });
    record.result = {
      transcript: normalizedTranscript,
      analysis,
      processedAt: Date.now(),
      processingMs: Date.now() - startedAt,
    };
    await saveResult(record.id, record.result);
    pushEvent(record, "analyze_done");

    await generateDocuments(record);
    record.status = "ready";
    if (record.audio && record.audioStorage !== "companion") {
      record.audioExpiresAt = Date.now() + SERVER_AUDIO_RETENTION_MS;
      record.audioDeletedAt = null;
      pushEvent(record, "server_audio_retention_started", `Original server audio will be deleted after ${SERVER_AUDIO_RETENTION_MS / (60 * 60 * 1_000)} hours unless removed sooner.`);
    }
    pushEvent(record, "ready");
    return saveRecord(record);
  } catch (e) {
    safeLog("bot-pipeline", e);
    return saveRecord(fail(record, ...mapPipelineError(e)));
  }
}

/** Re-run a server-target job from its temporary server-side audio file. */
export async function reprocessMeeting(
  meetingId: string,
  config?: PipelineConfig,
): Promise<BotMeetingRecord | null> {
  const record = await readRecord(meetingId);
  if (!record) return null;
  if (record.status === "ready") return record;
  if (!record.audio) {
    return saveRecord(fail(record, "NO_AUDIO", "No saved recording is available. Retry the bot join."));
  }
  return processSavedMeeting(meetingId, config);
}

/** Turn a thrown provider/network error into a user-safe code and message. */
export function mapPipelineError(e: unknown): [string, string] {
  if (e instanceof ConfigurationError) return ["CONFIGURATION_ERROR", e.message];
  if (e instanceof ProviderFailure) {
    if (e.code === "TIMEOUT") {
      return ["TIMEOUT", "The AI provider timed out while processing this meeting. Retry when the provider is available."];
    }
    if (e.code === "PROVIDER_INVALID_OUTPUT") {
      return ["PROVIDER_INVALID_OUTPUT", "The AI provider returned an unexpected response. Retry to try again."];
    }
    return ["PROVIDER_ERROR", e.message];
  }
  const err = e as { name?: string; status?: number } | null;
  const status = typeof err?.status === "number" ? err.status : undefined;
  const name = typeof err?.name === "string" ? err.name : "";
  if (name === "APIConnectionTimeoutError" || name === "TimeoutError" || name === "AbortError") {
    return ["TIMEOUT", "Transcription timed out. Try again when the provider is available."];
  }
  if (status === 401 || status === 403) {
    return ["PROVIDER_ERROR", "A provider rejected an API key. Check GROQ_API_KEY and GEMINI_API_KEY in .env.local."];
  }
  if (status === 429) {
    return ["PROVIDER_ERROR", "Rate limit reached at an AI provider. Retry shortly."];
  }
  return ["INTERNAL_ERROR", "Something went wrong while processing the meeting. If a server recording exists, it remains available only until its retention expiry."];
}
