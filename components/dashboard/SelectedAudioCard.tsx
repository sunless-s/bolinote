"use client";

/** Shows, previews and downloads the audio queued for processing. */

import { useEffect, useState } from "react";
import { Clock, Download, FileAudio, Mic, Trash2, UploadCloud } from "lucide-react";
import type { MeetingSource } from "@/lib/types";
import { formatBytes, formatDuration } from "@/lib/format";

interface SelectedAudioCardProps {
  file: File;
  source: MeetingSource;
  durationSec?: number;
  onRemove: () => void;
  disabled?: boolean;
}

export default function SelectedAudioCard({
  file,
  source,
  durationSec,
  onRemove,
  disabled = false,
}: SelectedAudioCardProps) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const SourceIcon = source === "recording" ? Mic : UploadCloud;

  // Keep the selected audio in memory only. Revoke the temporary URL when the
  // file changes or the card unmounts; the user can explicitly download a copy.
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div className="space-y-3 rounded-lg border border-night-600 bg-night-850 p-3.5">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-night-800">
          <FileAudio className="h-5 w-5 text-indigo-600" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-slate-100" title={file.name}>
            {file.name}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-400">
            <span className="inline-flex items-center gap-1">
              <SourceIcon className="h-3 w-3" aria-hidden="true" />
              {source === "recording" ? "Microphone recording" : "Uploaded file"}
            </span>
            <span>{formatBytes(file.size)}</span>
            {typeof durationSec === "number" && durationSec > 0 && (
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" aria-hidden="true" />
                {formatDuration(durationSec)}
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={onRemove}
          disabled={disabled}
          aria-label={`Remove ${file.name}`}
          className="shrink-0 rounded-lg border border-night-600 p-2 text-slate-400 transition hover:border-rose-500/50 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
        <audio
          controls
          preload="metadata"
          src={previewUrl ?? undefined}
          aria-label={source === "recording" ? "Listen to recording" : "Preview uploaded audio"}
          className="h-10 min-w-0 w-full flex-1 sm:w-auto"
        />
        {previewUrl ? (
          <a
            href={previewUrl}
            download={file.name || "bolinote-recording"}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-indigo-400/30 bg-indigo-500/10 px-3 py-2 text-xs font-medium text-indigo-200 transition hover:border-indigo-300/60 hover:bg-indigo-500/20"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Save audio to device
          </a>
        ) : (
          <span className="shrink-0 text-center text-xs text-slate-500">Preparing audio preview…</span>
        )}
      </div>
      <p className="text-[11px] leading-4 text-slate-500">
        Play it here or choose Save audio to device to keep a copy. BoliNote does not keep audio in meeting history.
      </p>
    </div>
  );
}
