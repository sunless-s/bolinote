"use client";

/**
 * Meeting bot panel — send a bot into a Zoom / Google Meet / Teams call and
 * watch it come back with a transcript and downloadable documents.
 *
 * Talks to /api/bot/meetings. A server-side worker joins and records; the
 * original audio is temporary server storage with an optional download and
 * auto-expiry. This panel lists, sends, polls, downloads and deletes meetings.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Globe,
  Loader2,
  RefreshCw,
  Send,
  Trash2,
  Video,
} from "lucide-react";
import { LANGUAGE_MODES, LANGUAGE_MODE_META, type LanguageMode } from "@/lib/types";
import { formatDuration } from "@/lib/format";

/* ------------------------------------------------------------------ */
/* Types (mirror of the API response)                                  */
/* ------------------------------------------------------------------ */

type BotStatus =
  | "queued"
  | "scheduled"
  | "joining"
  | "waiting_for_admission"
  | "recording"
  | "transcribing"
  | "analyzing"
  | "ready"
  | "failed";

interface MeetingSummary {
  id: string;
  createdAt: number;
  updatedAt: number;
  status: BotStatus;
  languageMode: LanguageMode;
  platform: string;
  meetingUrl: string;
  title: string;
  joinAt: string | null;
  hasAudio: boolean;
  canDownloadAudio: boolean;
  audioBytes: number | null;
  audioStorage: "server" | "companion";
  audioExpiresAt: number | null;
  audioChoice: "save" | "decline" | null;
  audioChoiceAt: number | null;
  audioDeletedAt: number | null;
  audioDeletionReason: "saved" | "declined" | "retention_expired" | "missing" | null;
  durationSec: number | null;
  hasResult: boolean;
  documents: { docx: boolean; html: boolean };
  error: { code: string; message: string; at: number } | null;
}

const ACTIVE_STATUSES: BotStatus[] = [
  "queued",
  "scheduled",
  "joining",
  "waiting_for_admission",
  "recording",
  "transcribing",
  "analyzing",
];

const STATUS_META: Record<BotStatus, { label: string; hint: string; tone: "idle" | "busy" | "ok" | "bad" }> = {
  queued: { label: "Queued", hint: "Waiting for the server worker", tone: "idle" },
  scheduled: { label: "Scheduled", hint: "The server worker will attempt to join at the set time", tone: "idle" },
  joining: { label: "Joining", hint: "Opening the meeting in the server browser", tone: "busy" },
  waiting_for_admission: { label: "Waiting for host", hint: "Ask the host to admit BoliNote Notetaker", tone: "busy" },
  recording: { label: "Recording", hint: "Capturing meeting audio to temporary server storage", tone: "busy" },
  transcribing: { label: "Transcribing", hint: "Groq Whisper is writing the transcript", tone: "busy" },
  analyzing: { label: "Summarising", hint: "Gemini is writing the minutes", tone: "busy" },
  ready: { label: "Ready", hint: "Transcript and documents are ready", tone: "ok" },
  failed: { label: "Failed", hint: "Something went wrong", tone: "bad" },
};

const PLATFORM_LABEL: Record<string, string> = {
  zoom: "Zoom",
  meet: "Google Meet",
  teams: "Microsoft Teams",
  webex: "Webex",
  other: "Meeting",
};

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

interface BotMeetingsPanelProps {
  /** Reuse the dashboard's language setting as the default. */
  defaultLanguageMode: LanguageMode;
}

export default function BotMeetingsPanel({ defaultLanguageMode }: BotMeetingsPanelProps) {
  const [meetings, setMeetings] = useState<MeetingSummary[]>([]);
  const [serverWorkerOnline, setServerWorkerOnline] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [meetingUrl, setMeetingUrl] = useState("");
  const [botName, setBotName] = useState("BoliNote Notetaker");
  const [languageMode, setLanguageMode] = useState<LanguageMode>(defaultLanguageMode);
  const [joinMode, setJoinMode] = useState<"now" | "schedule">("now");
  const [joinAt, setJoinAt] = useState("");
  const [sending, setSending] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async (): Promise<MeetingSummary[] | null> => {
    try {
      const res = await fetch("/api/bot/meetings", { cache: "no-store" });
      const json = (await res.json()) as
        | { ok: true; data: { meetings: MeetingSummary[]; serverWorkerOnline: boolean } }
        | { ok: false; error: { message: string } };
      if (!json.ok) {
        setError(json.error.message);
        return null;
      }
      setMeetings(json.data.meetings);
      setServerWorkerOnline(json.data.serverWorkerOnline);
      return json.data.meetings;
    } catch {
      setError("Could not reach the server. Check that the app is running.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial load + poll while any bot is in flight.
  useEffect(() => {
    let cancelled = false;

    const tick = async () => {
      const list = await refresh();
      if (cancelled) return;
      const anyActive = (list ?? []).some((m) => ACTIVE_STATUSES.includes(m.status));
      pollTimer.current = setTimeout(() => void tick(), anyActive ? 6000 : 12000);
    };

    void tick();
    return () => {
      cancelled = true;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [refresh]);

  // Keep the form in sync if the dashboard language changes before first send.
  useEffect(() => {
    setLanguageMode(defaultLanguageMode);
  }, [defaultLanguageMode]);

  const handleSend = useCallback(async () => {
    setError(null);
    setNotice(null);
    const url = meetingUrl.trim();
    if (!url) {
      setError("Paste the meeting link first.");
      return;
    }
    if (joinMode === "schedule" && !joinAt) {
      setError("Pick the date and time the meeting starts.");
      return;
    }

    setSending(true);
    try {
      const res = await fetch("/api/bot/meetings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          meetingUrl: url,
          botName: botName.trim() || "BoliNote Notetaker",
          languageMode,
          joinAt: joinMode === "schedule" ? new Date(joinAt).toISOString() : null,
        }),
      });
      const json = (await res.json()) as
        | { ok: true; data: { meeting: MeetingSummary } }
        | { ok: false; error: { code: string; message: string } };

      if (!json.ok) {
        setError(json.error.message);
        return;
      }

      setMeetingUrl("");
      setNotice(
        joinMode === "schedule"
          ? `Meeting queued for the server worker to join at ${new Date(joinAt).toLocaleString()}.`
          : "Meeting queued for the server worker. Original audio is kept temporarily for processing and an optional download, then auto-deleted.",
      );
      await refresh();
    } catch {
      setError("Could not send the bot. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  }, [meetingUrl, botName, languageMode, joinMode, joinAt, refresh]);

  const handleRetry = useCallback(
    async (id: string) => {
      setBusyId(id);
      setError(null);
      try {
        const res = await fetch(`/api/bot/meetings/${id}`, { method: "POST" });
        const json = (await res.json()) as
          | { ok: true; data: { reusingAudio?: boolean } }
          | { ok: false; error: { message: string } };
        if (!json.ok) setError(json.error.message);
        else setNotice(json.data.reusingAudio
          ? "Retry queued — the server worker will reprocess the retained audio without rejoining."
          : "Retry queued — the server worker will try to join the meeting again.");
        await refresh();
      } catch {
        setError("Could not start the retry.");
      } finally {
        setBusyId(null);
      }
    },
    [refresh],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      setBusyId(id);
      setError(null);
      try {
        const res = await fetch(`/api/bot/meetings/${id}`, { method: "DELETE" });
        const json = (await res.json()) as
          | { ok: true }
          | { ok: false; error: { message: string } };
        if (!json.ok) setError(json.error.message);
        else setNotice("Meeting result and any temporary server audio deleted from BoliNote.");
        await refresh();
      } catch {
        setError("Could not delete the meeting.");
      } finally {
        setBusyId(null);
      }
    },
    [refresh],
  );

  const handleDeleteAudio = useCallback(async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      const response = await fetch(`/api/bot/meetings/${id}/audio`, { method: "DELETE" });
      const json = await response.json() as { ok: boolean; error?: { message: string } };
      if (!json.ok) setError(json.error?.message || "Could not delete the server audio.");
      else setNotice("You declined a copy. The original audio was deleted from the server; the transcript and documents remain available.");
      await refresh();
    } catch {
      setError("Could not delete the server audio.");
    } finally {
      setBusyId(null);
    }
  }, [refresh]);

  return (
    <section
      aria-label="Join meetings with a bot"
      className="no-print rounded-2xl border border-night-700 bg-night-900 p-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Bot className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            Send a bot to a meeting
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Paste a Zoom, Google Meet, Teams or Webex link. The BoliNote server worker joins and records; the original audio is temporary and can be downloaded or deleted after processing.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-night-600 bg-night-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-400 transition hover:border-indigo-500/50 hover:text-indigo-200"
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          Refresh
        </button>
      </div>

      <div className="mt-4 rounded-xl border border-night-700 bg-night-850/80 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Bot className="mt-0.5 h-4 w-4 shrink-0 text-indigo-300" aria-hidden="true" />
            <div>
              <p className="text-xs font-semibold text-slate-200">Server meeting worker</p>
              <p className="mt-0.5 text-[11px] leading-5 text-slate-500">
                The server records to temporary disk, sends bounded audio segments to Groq, then creates the transcript and documents with Gemini. After processing, choose whether to download the original audio or delete it; unclaimed audio is removed automatically at expiry.
              </p>
            </div>
          </div>
          <span className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-[10px] font-semibold ${serverWorkerOnline ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-amber-500/30 bg-amber-500/10 text-amber-200"}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${serverWorkerOnline ? "bg-emerald-400" : "bg-amber-300"}`} />
            {serverWorkerOnline === null ? "Checking" : serverWorkerOnline ? "Online" : "Offline"}
          </span>
        </div>
        {serverWorkerOnline === false && (
          <p role="status" className="mt-3 text-[11px] leading-5 text-amber-200">
            The server worker is offline. New meetings cannot be queued until the worker service is healthy.
          </p>
        )}
      </div>

      {/* Send form */}
      <div className="mt-4 space-y-3">
        <div>
          <label htmlFor="bot-meeting-url" className="mb-1.5 block text-[11px] font-medium text-slate-400">
            Meeting link
          </label>
          <div className="flex items-center gap-2 rounded-xl border border-night-700 bg-night-850 px-3 focus-within:border-indigo-500/60">
            <Video className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
            <input
              id="bot-meeting-url"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://zoom.us/j/123456789?pwd=…"
              value={meetingUrl}
              onChange={(e) => setMeetingUrl(e.target.value)}
              disabled={sending}
              className="w-full bg-transparent py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none disabled:opacity-60"
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="bot-name" className="mb-1.5 block text-[11px] font-medium text-slate-400">
              Bot display name
            </label>
            <input
              id="bot-name"
              type="text"
              maxLength={100}
              value={botName}
              onChange={(e) => setBotName(e.target.value)}
              disabled={sending}
              className="w-full rounded-xl border border-night-700 bg-night-850 px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-indigo-500/60 focus:outline-none disabled:opacity-60"
            />
          </div>
          <div>
            <label htmlFor="bot-language" className="mb-1.5 block text-[11px] font-medium text-slate-400">
              Spoken language
            </label>
            <select
              id="bot-language"
              value={languageMode}
              onChange={(e) => setLanguageMode(e.target.value as LanguageMode)}
              disabled={sending}
              className="w-full rounded-xl border border-night-700 bg-night-850 px-3 py-2.5 text-sm text-slate-100 focus:border-indigo-500/60 focus:outline-none disabled:opacity-60"
            >
              {LANGUAGE_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {LANGUAGE_MODE_META[mode].name} — {LANGUAGE_MODE_META[mode].hint}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Join now / schedule */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-night-700 bg-night-850 p-1">
            <button
              type="button"
              onClick={() => setJoinMode("now")}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                joinMode === "now"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Join now
            </button>
            <button
              type="button"
              onClick={() => setJoinMode("schedule")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                joinMode === "schedule"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <CalendarClock className="h-3 w-3" aria-hidden="true" />
              Schedule
            </button>
          </div>
          {joinMode === "schedule" && (
            <input
              type="datetime-local"
              aria-label="Meeting start time"
              value={joinAt}
              onChange={(e) => setJoinAt(e.target.value)}
              disabled={sending}
              className="rounded-lg border border-night-700 bg-night-850 px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500/60 focus:outline-none"
            />
          )}
        </div>

        <button
          type="button"
          onClick={() => void handleSend()}
          disabled={sending || !meetingUrl.trim()}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {sending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Sending bot…
            </>
          ) : (
            <>
              <Send className="h-4 w-4" aria-hidden="true" />
              {joinMode === "schedule" ? "Schedule bot" : "Send bot to meeting"}
            </>
          )}
        </button>

        <p className="text-[11px] leading-5 text-slate-600">
          The server worker joins as a visible guest and may need host admission. It records meeting playback on the server (no camera or microphone is sent). Live join, host admission and server audio capture are not yet verified; obtain consent and test with a meeting you control before relying on it.
        </p>
      </div>

      {/* Errors / notices */}
      {error && (
        <p
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs leading-5 text-rose-200"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
      {notice && !error && (
        <p className="mt-3 flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs leading-5 text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {notice}
        </p>
      )}

      {/* Meeting list */}
      <div className="mt-5">
        <h3 className="text-[11px] font-semibold uppercase tracking-widest text-slate-600">
          Bot meetings ({meetings.length})
        </h3>

        {loading ? (
          <p className="mt-3 flex items-center gap-2 text-xs text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            Loading…
          </p>
        ) : meetings.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed border-night-700 bg-night-850/60 p-4 text-xs leading-6 text-slate-500">
            No bot meetings yet. Queue a test link above; if the guest join and audio capture succeed, its transcript and documents will appear here after the meeting ends.
          </p>
        ) : (
          <ul className="mt-3 space-y-2.5">
            {meetings.map((m) => {
              const meta = STATUS_META[m.status];
              const tone =
                meta.tone === "ok"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : meta.tone === "bad"
                    ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                    : meta.tone === "busy"
                      ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                      : "border-night-600 bg-night-850 text-slate-400";

              return (
                <li
                  key={m.id}
                  className="rounded-xl border border-night-700 bg-night-850/70 p-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-sm font-medium text-slate-100">
                        <Video className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                        <span className="truncate">
                          {PLATFORM_LABEL[m.platform] ?? "Meeting"} · {m.title}
                        </span>
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          {new Date(m.createdAt).toLocaleString()}
                        </span>
                        <span>{LANGUAGE_MODE_META[m.languageMode].name}</span>
                        {m.durationSec ? <span>{formatDuration(m.durationSec)}</span> : null}
                      </p>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${tone}`}
                    >
                      {meta.tone === "busy" && (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      )}
                      {meta.tone === "ok" && <CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
                      {meta.tone === "bad" && <AlertTriangle className="h-3 w-3" aria-hidden="true" />}
                      {meta.label}
                    </span>
                  </div>

                  <p className="mt-1.5 text-[11px] text-slate-500">{meta.hint}</p>

                  {m.error && (
                    <p className="mt-2 rounded-lg border border-rose-500/25 bg-rose-500/5 px-2.5 py-1.5 text-[11px] leading-5 text-rose-200">
                      {m.error.message}
                    </p>
                  )}

                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    {m.status === "ready" && m.documents.docx && (
                      <a
                        href={`/api/bot/meetings/${m.id}/document?type=docx`}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-indigo-500"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        Word (.docx)
                      </a>
                    )}
                    {m.status === "ready" && m.documents.html && (
                      <a
                        href={`/api/bot/meetings/${m.id}/document?type=html`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-night-600 bg-night-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition hover:border-indigo-500/50 hover:text-indigo-200"
                      >
                        <Globe className="h-3 w-3" aria-hidden="true" />
                        Web page
                      </a>
                    )}
                    {m.canDownloadAudio && (
                      <>
                        <form
                          action={`/api/bot/meetings/${m.id}/audio`}
                          method="POST"
                          className="inline-flex"
                          onSubmit={() => setNotice("Download started. The server copy will be deleted after the transfer completes.")}
                        >
                          <input type="hidden" name="choice" value="save" />
                          <button
                            type="submit"
                            disabled={busyId === m.id}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/20 disabled:opacity-50"
                          >
                            <Download className="h-3 w-3" aria-hidden="true" />
                            {m.audioChoice === "save" ? "Retry audio download" : "Save original audio"}
                          </button>
                        </form>
                        <button
                          type="button"
                          onClick={() => void handleDeleteAudio(m.id)}
                          disabled={busyId === m.id}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-night-600 bg-night-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-400 transition hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          I don&apos;t need a copy
                        </button>
                        <span className="inline-flex items-center gap-1 text-[10px] text-slate-500">
                          <FileText className="h-3 w-3" aria-hidden="true" />
                          {m.audioBytes ? `${(m.audioBytes / (1024 * 1024)).toFixed(1)} MB · ` : ""}
                          {m.audioExpiresAt ? `Auto-deletes ${new Date(m.audioExpiresAt).toLocaleString()}` : "Auto-deletes after processing"}
                        </span>
                      </>
                    )}
                    {m.hasAudio && m.audioChoice === "decline" && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteAudio(m.id)}
                        disabled={busyId === m.id}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        Retry audio deletion
                      </button>
                    )}
                    {m.audioDeletedAt && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                        <FileText className="h-3 w-3" aria-hidden="true" />
                        {m.audioDeletionReason === "saved"
                          ? "Save choice recorded; server copy deleted after download"
                          : m.audioDeletionReason === "declined"
                            ? "You declined a copy; server audio deleted"
                            : m.audioDeletionReason === "retention_expired"
                              ? m.audioChoice === "save"
                                ? "Server audio expired before the download completed"
                                : "Unclaimed server audio expired and was deleted"
                              : m.audioDeletionReason === "missing"
                                ? "Original audio is unavailable; transcript and documents remain"
                                : "Original server audio deleted; transcript and documents remain"}
                      </span>
                    )}
                    {m.status === "failed" && (
                      <button
                        type="button"
                        onClick={() => void handleRetry(m.id)}
                        disabled={busyId === m.id}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                      >
                        {busyId === m.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        )}
                        {m.hasAudio && m.audioStorage === "server" ? "Retry from saved audio" : "Retry bot join"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDelete(m.id)}
                      disabled={busyId === m.id}
                      className="ml-auto inline-flex items-center gap-1 rounded-lg border border-night-600 bg-night-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-400 transition hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      Delete result
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
