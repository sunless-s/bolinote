"use client";

/**
 * Microphone recording card: start / pause / resume / stop, an accurate
 * elapsed-time timer, a status indicator and a live waveform drawn from the
 * Web Audio API analyser.
 */

import { useEffect, useRef } from "react";
import {
  AudioLines,
  CircleAlert,
  LoaderCircle,
  Mic,
  Pause,
  Play,
  Square,
  X,
} from "lucide-react";
import { formatDuration } from "@/lib/format";
import type { LanguageMode } from "@/lib/types";
import { useAudioRecorder } from "./useAudioRecorder";
import { useLiveTranscript, type LiveTranscriptState } from "./useLiveTranscript";

interface AudioRecorderProps {
  onRecordingComplete: (file: File, durationSec: number) => void;
  languageMode: LanguageMode;
  livePreviewEnabled: boolean;
  onToggleLivePreview: () => void;
  onLiveTranscriptChange: (state: LiveTranscriptState) => void;
  /** Disabled while a meeting is being processed. */
  disabled?: boolean;
}

export default function AudioRecorder({
  onRecordingComplete,
  languageMode,
  livePreviewEnabled,
  onToggleLivePreview,
  onLiveTranscriptChange,
  disabled = false,
}: AudioRecorderProps) {
  const { state, analyserRef, start, pause, resume, stop, dismissError } =
    useAudioRecorder(onRecordingComplete);
  useLiveTranscript({
    enabled: livePreviewEnabled,
    recording: state.status === "recording",
    languageMode,
    onChange: onLiveTranscriptChange,
  });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bufferRef = useRef<Uint8Array<ArrayBuffer> | null>(null);

  // Live waveform rendering.
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;

      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width === 0 || height === 0) return;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const midY = height / 2;
      const analyser = analyserRef.current;
      const isActive = state.status === "recording" || state.status === "paused";

      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.strokeStyle =
        state.status === "recording"
          ? "#58735a"
          : state.status === "paused"
            ? "#ad7b2c"
            : "#c9c1b3";
      ctx.beginPath();

      if (analyser && isActive) {
        const count = analyser.fftSize;
        if (!bufferRef.current || bufferRef.current.length !== count) {
          bufferRef.current = new Uint8Array(count);
        }
        const data = bufferRef.current;
        analyser.getByteTimeDomainData(data);
        const step = width / data.length;
        const amplitude = (height / 2 - 4) * (state.status === "paused" ? 0.25 : 0.95);
        for (let i = 0; i < data.length; i += 1) {
          const y = midY + ((data[i] - 128) / 128) * amplitude;
          if (i === 0) ctx.moveTo(0, y);
          else ctx.lineTo(i * step, y);
        }
      } else {
        ctx.moveTo(0, midY);
        ctx.lineTo(width, midY);
      }
      ctx.stroke();
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [state.status, analyserRef]);

  const isRecording = state.status === "recording";
  const isPaused = state.status === "paused";
  const isRequesting = state.status === "requesting";
  const isActive = isRecording || isPaused;

  return (
    <div className="rounded-xl border border-night-700 bg-night-850 p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
          <Mic className="h-4 w-4 text-indigo-400" aria-hidden="true" />
          Record from microphone
        </h3>
        <span
          aria-live="polite"
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
            isRecording
              ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
              : isPaused
                ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                : "border-night-600 bg-night-800 text-slate-400"
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              isRecording
                ? "animate-rec-pulse bg-rose-400"
                : isPaused
                  ? "bg-amber-400"
                  : "bg-slate-500"
            }`}
          />
          {isRecording ? "Recording" : isPaused ? "Paused" : isRequesting ? "Requesting mic…" : "Ready"}
        </span>
      </div>

      <div className="mt-3 flex items-center gap-4">
        <div
          className="w-[4.5rem] shrink-0 text-2xl font-semibold tabular-nums tracking-tight text-slate-100"
          aria-label="Elapsed recording time"
        >
          {formatDuration(state.elapsedSec)}
        </div>
        <canvas
          ref={canvasRef}
          className="h-12 min-w-0 flex-1"
          aria-hidden="true"
        />
      </div>

      {state.error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs leading-5 text-rose-200"
        >
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{state.error}</span>
          <button
            type="button"
            onClick={dismissError}
            aria-label="Dismiss recording error"
            className="rounded p-0.5 text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-700"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {!isActive ? (
          <button
            type="button"
            onClick={() => void start()}
            disabled={disabled || isRequesting}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isRequesting ? (
              <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Mic className="h-4 w-4" aria-hidden="true" />
            )}
            {isRequesting ? "Requesting microphone…" : "Start recording"}
          </button>
        ) : (
          <>
            {isRecording ? (
              <button
                type="button"
                onClick={pause}
                className="inline-flex items-center gap-2 rounded-lg border border-night-600 bg-night-800 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:border-amber-500/50 hover:text-amber-200"
              >
                <Pause className="h-4 w-4" aria-hidden="true" />
                Pause
              </button>
            ) : (
              <button
                type="button"
                onClick={resume}
                className="inline-flex items-center gap-2 rounded-lg border border-night-600 bg-night-800 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:border-indigo-500/50 hover:text-indigo-200"
              >
                <Play className="h-4 w-4" aria-hidden="true" />
                Resume
              </button>
            )}
            <button
              type="button"
              onClick={stop}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-rose-500"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              Stop &amp; save
            </button>
          </>
        )}
      </div>

      <div className="mt-4 flex flex-col gap-3 border-t border-night-700 pt-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-2.5">
          <AudioLines className={`mt-0.5 h-4 w-4 shrink-0 ${livePreviewEnabled ? "text-emerald-600" : "text-slate-500"}`} aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-300">
              Live transcript <span className="ml-1 text-[10px] font-normal text-slate-500">{livePreviewEnabled ? "On · as spoken" : "Optional"}</span>
            </p>
            <p className="mt-0.5 max-w-xs text-[11px] leading-4 text-slate-500">
              A temporary browser preview. Depending on your browser, audio may be sent to its speech service; your recording and final notes are unchanged.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleLivePreview}
          aria-pressed={livePreviewEnabled}
          className={`shrink-0 self-start rounded-md border px-2.5 py-1.5 text-[11px] font-semibold transition sm:self-center ${livePreviewEnabled ? "border-emerald-600/30 bg-emerald-50 text-emerald-700 hover:bg-emerald-100" : "border-night-600 bg-night-900 text-slate-300 hover:border-indigo-300 hover:text-indigo-700"}`}
        >
          {livePreviewEnabled ? "Turn off" : "Enable preview"}
        </button>
      </div>

      {isActive && (
        <p className="mt-2.5 text-[11px] leading-4 text-slate-500">
          The recording stays in this tab until processing; live preview may use your browser’s speech service. Maximum 25 MB.
        </p>
      )}
    </div>
  );
}