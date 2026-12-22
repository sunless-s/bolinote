"use client";

/** Separate, temporary pane for the as-spoken browser transcript preview. */

import { AudioLines, CircleAlert, LoaderCircle, X } from "lucide-react";
import type { LiveTranscriptState } from "./useLiveTranscript";

export default function LiveTranscriptPanel({
  state,
  hasQueuedRecording,
  onClose,
  onDisable,
}: {
  state: LiveTranscriptState;
  hasQueuedRecording: boolean;
  onClose: () => void;
  onDisable: () => void;
}) {
  const statusLabel = {
    off: "Off",
    ready: "Ready",
    starting: "Connecting",
    listening: "Listening",
    paused: "Paused",
    unsupported: "Unavailable",
    error: "Stopped",
  }[state.status];

  return (
    <section aria-label="Live transcript preview" className="rounded-2xl border border-night-700 bg-night-900 p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3 border-b border-night-700 pb-3">
        <div>
          <p className="text-xs font-semibold text-slate-300">Live transcript draft</p>
          <p className="mt-1 text-[11px] leading-4 text-slate-500">As spoken · live recognition may be approximate; output language applies after processing</p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium ${state.status === "listening" ? "border-emerald-500/30 bg-emerald-50 text-emerald-200" : "border-night-600 bg-night-850 text-slate-500"}`}>
            {state.status === "starting" ? (
              <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <span className={`h-1.5 w-1.5 rounded-full ${state.status === "listening" ? "bg-emerald-500" : "bg-slate-500"}`} aria-hidden="true" />
            )}
            {statusLabel}
          </span>
          <button type="button" onClick={onClose} aria-label="Close transcript view" className="rounded-md p-1.5 text-slate-500 transition hover:bg-night-850 hover:text-slate-200">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div aria-live="polite" className="mt-3 max-h-[55vh] min-h-48 overflow-y-auto rounded-lg bg-night-850/70 p-4">
        {state.error && (
          <p role="status" className="flex items-start gap-2 text-xs leading-5 text-amber-200">
            <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {state.error}
          </p>
        )}
        {state.finalText || state.interimText ? (
          <p className="whitespace-pre-wrap text-sm leading-7 text-slate-200">
            {state.finalText}
            {state.finalText && state.interimText ? " " : ""}
            {state.interimText && <span className="italic text-slate-500">{state.interimText}</span>}
          </p>
        ) : !state.error ? (
          <div className="flex min-h-40 flex-col items-center justify-center text-center">
            <AudioLines className="h-5 w-5 text-violet-400" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-slate-300">
              {hasQueuedRecording
                ? "No clear speech was captured in the preview."
                : state.status === "listening" || state.status === "starting"
                  ? "Waiting for speech…"
                  : "Start recording to see words appear here."}
            </p>
            {hasQueuedRecording && (
              <p className="mt-1 max-w-xs text-xs leading-5 text-slate-500">
                Your full recording is ready. Process it for the cleaned dialogue and meeting notes.
              </p>
            )}
          </div>
        ) : null}
      </div>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <p className="max-w-lg text-[11px] leading-5 text-slate-500">
          This draft is not saved or sent to BoliNote. Depending on your browser, audio may be sent to its speech-recognition service. After Stop, BoliNote still runs its usual Whisper transcription and notes workflow.
        </p>
        <button type="button" onClick={onDisable} className="shrink-0 self-start rounded-md px-2 py-1 text-[10px] font-medium text-slate-500 underline decoration-night-600 underline-offset-2 transition hover:text-slate-300 sm:self-auto">
          Turn off live preview
        </button>
      </div>
    </section>
  );
}
