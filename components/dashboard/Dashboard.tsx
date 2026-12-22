"use client";

/**
 * BoliNote dashboard — orchestrates audio capture/upload, settings, the
 * processing pipeline call, results, chat and localStorage-backed history.
 */

import { useCallback, useEffect, useState } from "react";
import {
  CircleAlert,
  Copy,
  Info,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide-react";
import { ApiClientError, processMeeting } from "@/lib/api";
import { copyToClipboard, createId } from "@/lib/format";
import type { LanguageMode, MeetingSource, OutputLanguage, SavedMeeting } from "@/lib/types";
import { normalizeAudioType } from "@/lib/validation";
import {
  DEFAULT_SETTINGS,
  deleteMeeting,
  loadMeetings,
  loadSettings,
  saveMeeting,
  saveSettings,
  type AppSettings,
} from "@/lib/storage";
import AudioRecorder from "@/components/recorder/AudioRecorder";
import LiveTranscriptPanel from "@/components/recorder/LiveTranscriptPanel";
import {
  EMPTY_LIVE_TRANSCRIPT,
  type LiveTranscriptState,
} from "@/components/recorder/useLiveTranscript";
import AudioUploader from "@/components/uploader/AudioUploader";
import SettingsPanel from "./SettingsPanel";
import SelectedAudioCard from "./SelectedAudioCard";
import Header from "./Header";
import MeetingChat from "@/components/meeting-chat/MeetingChat";
import MeetingHistory from "@/components/meeting-history/MeetingHistory";
import EmptyState from "@/components/results/EmptyState";
import ProcessingState from "@/components/results/ProcessingState";
import ResultsPanel from "@/components/results/ResultsPanel";

interface QueuedAudio {
  file: File;
  source: MeetingSource;
  durationSec?: number;
}

type ProcessStatus = "idle" | "processing" | "error";

export default function Dashboard() {
  const [queuedAudio, setQueuedAudio] = useState<QueuedAudio | null>(null);
  const [inputMode, setInputMode] = useState<"record" | "upload">("record");
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [status, setStatus] = useState<ProcessStatus>("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeMeeting, setActiveMeeting] = useState<SavedMeeting | null>(null);
  const [meetings, setMeetings] = useState<SavedMeeting[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [privacyNote, setPrivacyNote] = useState<string | null>(null);
  const [diagnosticLog, setDiagnosticLog] = useState<string[]>([]);
  const [diagnosticCopied, setDiagnosticCopied] = useState(false);
  const [livePreviewEnabled, setLivePreviewEnabled] = useState(false);
  const [showLiveTranscriptPanel, setShowLiveTranscriptPanel] = useState(false);
  const [liveTranscriptState, setLiveTranscriptState] = useState<LiveTranscriptState>(EMPTY_LIVE_TRANSCRIPT);

  const appendDiagnostic = useCallback((detail: string) => {
    const line = `${new Date().toISOString()} ${detail}`;
    setDiagnosticLog((previous) => [...previous, line].slice(-30));
  }, []);

  const copyDiagnosticLog = useCallback(async () => {
    const copied = await copyToClipboard(diagnosticLog.join("\n"));
    setDiagnosticCopied(copied);
    if (copied) window.setTimeout(() => setDiagnosticCopied(false), 2000);
  }, [diagnosticLog]);

  const updateLiveTranscript = useCallback((next: LiveTranscriptState) => {
    setLiveTranscriptState(next);
  }, []);

  const toggleLivePreview = useCallback(() => {
    if (livePreviewEnabled) {
      setLivePreviewEnabled(false);
      setShowLiveTranscriptPanel(false);
      setLiveTranscriptState(EMPTY_LIVE_TRANSCRIPT);
    } else {
      setLivePreviewEnabled(true);
      setShowLiveTranscriptPanel(true);
    }
  }, [livePreviewEnabled]);

  const handleInputModeChange = useCallback((mode: "record" | "upload") => {
    if (mode === "upload") {
      setLivePreviewEnabled(false);
      setShowLiveTranscriptPanel(false);
      setLiveTranscriptState(EMPTY_LIVE_TRANSCRIPT);
    }
    setInputMode(mode);
  }, []);

  // Load persisted state after mount (localStorage is client-only).
  useEffect(() => {
    setMeetings(loadMeetings());
    setSettings(loadSettings());
    setHydrated(true);
  }, []);

  // Persist settings changes.
  useEffect(() => {
    if (hydrated) saveSettings(settings);
  }, [settings, hydrated]);

  const setLanguageMode = useCallback((languageMode: LanguageMode) => {
    setSettings((prev) => ({ ...prev, languageMode }));
    const whisperHint = languageMode === "nepanglish" ? "auto" : languageMode === "nepali" ? "ne" : "en";
    appendDiagnostic(`language-selected mode=${languageMode} whisperHint=${whisperHint}`);
  }, [appendDiagnostic]);

  const setOutputLanguage = useCallback((outputLanguage: OutputLanguage) => {
    setSettings((prev) => ({ ...prev, outputLanguage }));
    appendDiagnostic(`output-language-selected language=${outputLanguage}`);
  }, [appendDiagnostic]);

  const setPrivacyDelete = useCallback((privacyDelete: boolean) => {
    setSettings((prev) => ({ ...prev, privacyDelete }));
  }, []);

  const queueAudio = useCallback((file: File, source: MeetingSource, durationSec?: number) => {
    if (source === "upload") {
      setLivePreviewEnabled(false);
      setShowLiveTranscriptPanel(false);
      setLiveTranscriptState(EMPTY_LIVE_TRANSCRIPT);
    }
    setQueuedAudio({ file, source, durationSec });
    setInputMode(source === "recording" ? "record" : "upload");
    setErrorMsg(null);
    setStatus((prev) => (prev === "error" ? "idle" : prev));
  }, []);

  const handleRecordingComplete = useCallback((file: File, durationSec: number) => {
    queueAudio(file, "recording", durationSec);
    setLiveTranscriptState((previous) => ({
      ...previous,
      status: livePreviewEnabled
        ? previous.finalText || previous.interimText
          ? "paused"
          : "ready"
        : "off",
    }));
  }, [livePreviewEnabled, queueAudio]);

  const handleProcess = useCallback(async () => {
    if (!queuedAudio || status === "processing") return;
    const audioTypeCandidate = normalizeAudioType(queuedAudio.file.type);
    const audioType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(audioTypeCandidate)
      ? audioTypeCandidate
      : "unknown";
    const rawAudioType = queuedAudio.file.type
      .replace(/[^A-Za-z0-9.+;= -]/g, "")
      .slice(0, 80) || "unknown";
    const whisperHint = settings.languageMode === "nepanglish"
      ? "auto"
      : settings.languageMode === "nepali"
        ? "ne"
        : "en";
    const duration = typeof queuedAudio.durationSec === "number"
      ? String(queuedAudio.durationSec)
      : "unknown";
    appendDiagnostic(
      `process-start mode=${settings.languageMode} whisperHint=${whisperHint} outputLanguage=${settings.outputLanguage} source=${queuedAudio.source} audioType=${audioType} rawAudioType=${rawAudioType} audioBytes=${queuedAudio.file.size} durationSec=${duration}`,
    );
    setDiagnosticCopied(false);
    setStatus("processing");
    setErrorMsg(null);
    setStorageWarning(null);
    setPrivacyNote(null);

    try {
      const { analysis, processingMs } = await processMeeting({
        file: queuedAudio.file,
        languageMode: settings.languageMode,
        outputLanguage: settings.outputLanguage,
      });
      appendDiagnostic(`process-success pipelineMs=${processingMs}`);
      setLivePreviewEnabled(false);
      setShowLiveTranscriptPanel(false);
      setLiveTranscriptState(EMPTY_LIVE_TRANSCRIPT);

      const meeting: SavedMeeting = {
        id: createId("m"),
        createdAt: Date.now(),
        languageMode: settings.languageMode,
        outputLanguage: settings.outputLanguage,
        source: queuedAudio.source,
        audioDurationSec: queuedAudio.durationSec,
        result: analysis,
      };

      setActiveMeeting(meeting);
      setStatus("idle");

      const saveResult = saveMeeting(meeting);
      if (saveResult.ok) {
        setMeetings(saveResult.meetings);
        setStorageWarning(null);
      } else {
        setStorageWarning(
          saveResult.error === "QUOTA_EXCEEDED"
            ? "This meeting could not be saved to browser storage (the transcript may be too large or storage is full). It is still available in this tab."
            : "Browser storage is unavailable, so this meeting will not survive a refresh.",
        );
      }

      if (settings.privacyDelete) {
        setQueuedAudio(null);
        setPrivacyNote(
          "Audio was discarded from browser memory immediately after transcription. Note: Groq and Google process audio under their own data policies — BoliNote cannot delete provider-side copies.",
        );
      } else {
        setPrivacyNote(
          "Audio was not stored by BoliNote. It stays in this browser tab only until you queue another file or start a new meeting. Provider-side handling follows Groq/Google policies.",
        );
      }
    } catch (e) {
      if (e instanceof ApiClientError) {
        appendDiagnostic(`process-failed apiCode=${e.code} apiHttp=${e.status}`);
        if (e.diagnostic) {
          const d = e.diagnostic;
          const providerFields = [
            `provider=${d.provider}`,
            `stage=${d.stage}`,
            d.model ? `model=${d.model}` : undefined,
            d.errorName ? `error=${d.errorName}` : undefined,
            typeof d.httpStatus === "number" ? `providerHttp=${d.httpStatus}` : undefined,
            d.errorCode ? `providerCode=${d.errorCode}` : undefined,
            d.errorType ? `providerType=${d.errorType}` : undefined,
            d.errorParam ? `providerParam=${d.errorParam}` : undefined,
          ].filter((field): field is string => Boolean(field));
          appendDiagnostic(`provider-response ${providerFields.join(" ")}`);
        }
      } else {
        const name = e instanceof Error && /^[A-Za-z0-9_.-]{1,80}$/.test(e.name)
          ? e.name
          : "UnknownError";
        appendDiagnostic(`process-failed clientError=${name}`);
      }
      setStatus("error");
      setErrorMsg(
        e instanceof ApiClientError
          ? e.message
          : "Something went wrong while processing the meeting. Please try again.",
      );
    }
  }, [appendDiagnostic, queuedAudio, status, settings.languageMode, settings.outputLanguage, settings.privacyDelete]);

  const handleNewMeeting = useCallback(() => {
    setActiveMeeting(null);
    setQueuedAudio(null);
    setLivePreviewEnabled(false);
    setShowLiveTranscriptPanel(false);
    setLiveTranscriptState(EMPTY_LIVE_TRANSCRIPT);
    setStatus("idle");
    setErrorMsg(null);
    setStorageWarning(null);
    setPrivacyNote(null);
  }, []);

  const handleOpenMeeting = useCallback((meeting: SavedMeeting) => {
    setActiveMeeting(meeting);
    setQueuedAudio(null);
    setLivePreviewEnabled(false);
    setShowLiveTranscriptPanel(false);
    setLiveTranscriptState(EMPTY_LIVE_TRANSCRIPT);
    setStatus("idle");
    setErrorMsg(null);
    setStorageWarning(null);
    setPrivacyNote(null);
  }, []);

  const handleDeleteMeeting = useCallback(
    (id: string) => {
      setMeetings(deleteMeeting(id));
      setActiveMeeting((prev) => (prev?.id === id ? null : prev));
    },
    [],
  );

  const processing = status === "processing";

  return (
    <div className="min-h-dvh bg-night-950">
      <Header />

      <main className="mx-auto w-full max-w-7xl px-4 pb-14 pt-8 sm:px-6 sm:pt-12 lg:px-8">
        <section className="mb-8 flex flex-col justify-between gap-5 border-b border-night-700 pb-7 sm:flex-row sm:items-end">
          <div className="max-w-3xl">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-violet-400">
              Meeting notes · Nepali, Nepanglish, English
            </p>
            <h1 className="mt-3 max-w-3xl font-serif text-[2.25rem] font-medium leading-[1.06] tracking-[-0.04em] text-slate-50 sm:text-[3.35rem]">
              Good conversations deserve <span className="italic text-indigo-600">clear notes.</span>
            </h1>
            <p className="mt-3 max-w-xl text-[15px] leading-7 text-slate-500">
              Start with a recording. Leave with a transcript, the decisions, and what happens next.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-xs font-medium text-slate-500" aria-label="Three simple steps">
            <span className="inline-flex items-center gap-1.5"><span className="flex h-5 w-5 items-center justify-center rounded-full border border-night-600 bg-night-900 text-[10px] text-slate-300">1</span>Audio</span>
            <span aria-hidden="true" className="text-slate-600">—</span>
            <span className="inline-flex items-center gap-1.5"><span className="flex h-5 w-5 items-center justify-center rounded-full border border-night-600 bg-night-900 text-[10px] text-slate-300">2</span>Language</span>
            <span aria-hidden="true" className="text-slate-600">—</span>
            <span className="inline-flex items-center gap-1.5"><span className="flex h-5 w-5 items-center justify-center rounded-full border border-night-600 bg-night-900 text-[10px] text-slate-300">3</span>Notes</span>
          </div>
        </section>

        <div className="grid min-w-0 grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(320px,0.86fr)_minmax(0,1.42fr)] lg:gap-7">
          <aside className="no-print min-w-0 space-y-4">
            <section
              aria-label="Create meeting notes"
              className="rounded-2xl border border-night-700 bg-night-900 p-4 shadow-sm sm:p-5"
            >
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-night-600 bg-night-850 font-serif text-sm text-slate-400">1</span>
                <div>
                  <h2 className="font-serif text-xl font-semibold tracking-tight text-slate-50">Bring in a recording</h2>
                  <p className="mt-1 text-xs leading-5 text-slate-500">Record now, or choose a file you already have.</p>
                </div>
              </div>

              {queuedAudio ? (
                <div className="mt-5">
                  <SelectedAudioCard
                    file={queuedAudio.file}
                    source={queuedAudio.source}
                    durationSec={queuedAudio.durationSec}
                    onRemove={() => {
                      setQueuedAudio(null);
                      if (queuedAudio.source === "recording") {
                        setLiveTranscriptState(EMPTY_LIVE_TRANSCRIPT);
                      }
                    }}
                    disabled={processing}
                  />
                </div>
              ) : (
                <div className="mt-5">
                  <div role="group" aria-label="Choose how to add audio" className="grid grid-cols-2 gap-1 rounded-lg border border-night-700 bg-night-850 p-1">
                    <button
                      type="button"
                      aria-pressed={inputMode === "record"}
                      disabled={processing}
                      onClick={() => handleInputModeChange("record")}
                      className={`rounded-md px-3 py-2 text-xs font-semibold transition ${inputMode === "record" ? "bg-night-900 text-slate-100 shadow-sm" : "text-slate-500 hover:text-slate-300"}`}
                    >
                      Record
                    </button>
                    <button
                      type="button"
                      aria-pressed={inputMode === "upload"}
                      disabled={processing}
                      onClick={() => handleInputModeChange("upload")}
                      className={`rounded-md px-3 py-2 text-xs font-semibold transition ${inputMode === "upload" ? "bg-night-900 text-slate-100 shadow-sm" : "text-slate-500 hover:text-slate-300"}`}
                    >
                      Upload a file
                    </button>
                  </div>
                  <div className="mt-3">
                    {inputMode === "record" ? (
                      <AudioRecorder
                        disabled={processing}
                        languageMode={settings.languageMode}
                        livePreviewEnabled={livePreviewEnabled}
                        onToggleLivePreview={toggleLivePreview}
                        onLiveTranscriptChange={updateLiveTranscript}
                        onRecordingComplete={handleRecordingComplete}
                      />
                    ) : (
                      <AudioUploader
                        disabled={processing}
                        onFileSelected={(file) => queueAudio(file, "upload")}
                      />
                    )}
                  </div>
                </div>
              )}

              <div className="my-5 border-t border-night-700" />

              <SettingsPanel
                languageMode={settings.languageMode}
                onLanguageModeChange={setLanguageMode}
                outputLanguage={settings.outputLanguage}
                onOutputLanguageChange={setOutputLanguage}
                privacyDelete={settings.privacyDelete}
                onPrivacyDeleteChange={setPrivacyDelete}
                disabled={processing}
              />

              <button
                type="button"
                onClick={() => void handleProcess()}
                disabled={!queuedAudio || processing}
                className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {processing ? "Working on your notes…" : "Create meeting notes"}
              </button>
              <p className="mt-2 text-center text-[11px] leading-4 text-slate-500">
                We’ll transcribe, tidy, and organize the conversation. Audio is not saved in meeting history.
              </p>

              {privacyNote && (
                <p className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3 text-[11px] leading-5 text-emerald-200/90">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {privacyNote}
                </p>
              )}
            </section>

          </aside>

          <div className="min-w-0 space-y-4">
            {livePreviewEnabled && (
              showLiveTranscriptPanel ? (
                <LiveTranscriptPanel
                  state={liveTranscriptState}
                  hasQueuedRecording={queuedAudio?.source === "recording"}
                  onClose={() => setShowLiveTranscriptPanel(false)}
                  onDisable={toggleLivePreview}
                />
              ) : (
                <div className="flex flex-col gap-3 rounded-xl border border-emerald-600/20 bg-emerald-50/70 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-xs font-semibold text-emerald-800">Live transcript preview is on</p>
                    <p className="mt-0.5 text-[11px] leading-4 text-emerald-800/70">The draft stays in this tab and is separate from your final dialogue.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowLiveTranscriptPanel(true)}
                    className="shrink-0 self-start rounded-md border border-emerald-700/20 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100 sm:self-center"
                  >
                    Open transcript
                  </button>
                </div>
              )
            )}

            {status === "error" && errorMsg && (
              <div
                role="alert"
                className="flex flex-wrap items-start gap-3 rounded-xl border border-rose-500/35 bg-rose-50 p-4"
              >
                <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-rose-200">Couldn’t finish these notes</p>
                  <p className="mt-1 text-xs leading-5 text-rose-200/80">{errorMsg}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {queuedAudio && (
                    <button
                      type="button"
                      onClick={() => void handleProcess()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 px-2.5 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      Try again
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setStatus("idle");
                      setErrorMsg(null);
                    }}
                    aria-label="Dismiss error"
                    className="rounded-lg border border-rose-500/40 p-1.5 text-rose-300 transition hover:bg-rose-100"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
                {diagnosticLog.length > 0 && (
                  <details open className="basis-full rounded-lg border border-rose-500/20 bg-white/50 p-3">
                    <summary className="cursor-pointer text-xs font-semibold text-rose-200">
                      Safe diagnostic log — click Copy log to share
                    </summary>
                    <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-night-850 p-2 font-mono text-[10px] leading-4 text-slate-400">
                      {diagnosticLog.join("\n")}
                    </pre>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[10px] leading-4 text-slate-500">
                        Contains settings, file metadata, and safe status codes only — no audio, transcript, raw provider messages, or API keys.
                      </p>
                      <button
                        type="button"
                        onClick={() => void copyDiagnosticLog()}
                        className="inline-flex items-center gap-1.5 rounded-md border border-night-600 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-night-800"
                      >
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        {diagnosticCopied ? "Copied" : "Copy log"}
                      </button>
                    </div>
                  </details>
                )}
              </div>
            )}

            {storageWarning && (
              <div
                role="status"
                className="flex items-start gap-3 rounded-xl border border-amber-500/35 bg-amber-50 p-4"
              >
                <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
                <p className="min-w-0 flex-1 text-xs leading-5 text-amber-200/90">{storageWarning}</p>
                <button
                  type="button"
                  onClick={() => setStorageWarning(null)}
                  aria-label="Dismiss storage warning"
                  className="shrink-0 rounded-lg border border-amber-500/40 p-1.5 text-amber-300 transition hover:bg-amber-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            {processing ? (
              <ProcessingState />
            ) : activeMeeting ? (
              <>
                <ResultsPanel meeting={activeMeeting} onNewMeeting={handleNewMeeting} />
                <MeetingChat
                  key={activeMeeting.id}
                  transcript={activeMeeting.result.cleanedTranscript}
                />
              </>
            ) : (
              <EmptyState />
            )}
          </div>
        </div>

        <div className="no-print mt-5">
          <MeetingHistory
            meetings={meetings}
            activeId={activeMeeting?.id ?? null}
            onOpen={handleOpenMeeting}
            onDelete={handleDeleteMeeting}
            onNew={handleNewMeeting}
            hydrated={hydrated}
          />
        </div>

        <p className="mt-7 flex items-start gap-2 text-[11px] leading-4 text-slate-500">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
          Your microphone is requested only when you press Start recording. Permission details depend on your browser.
        </p>
      </main>
    </div>
  );
}