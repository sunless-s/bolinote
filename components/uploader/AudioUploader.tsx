"use client";

/**
 * Drag & drop / picker uploader for meeting audio.
 * Client-side validation mirrors the server rules; the server re-validates.
 */

import { useRef, useState, type DragEvent } from "react";
import { CloudUpload, CircleAlert, X } from "lucide-react";
import {
  ACCEPTED_AUDIO_INPUT_VALUE,
  validateAudioFile,
} from "@/lib/validation";

interface AudioUploaderProps {
  onFileSelected: (file: File) => void;
  disabled?: boolean;
}

export default function AudioUploader({
  onFileSelected,
  disabled = false,
}: AudioUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFiles = (files: FileList | null) => {
    if (disabled) return;
    const file = files?.[0];
    if (!file) return;
    const check = validateAudioFile(file);
    if (!check.ok) {
      setError(check.message);
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setError(null);
    onFileSelected(file);
    if (inputRef.current) inputRef.current.value = "";
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    handleFiles(e.dataTransfer?.files ?? null);
  };

  return (
    <div>
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-label="Upload an audio file: drag and drop or press Enter to browse"
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) inputRef.current?.click();
        }}
        onKeyDown={(e) => {
          if (!disabled && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragActive(true);
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          if (!disabled) setDragActive(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          // Only deactivate when the pointer truly leaves the zone
          // (dragleave also fires when moving onto child elements).
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragActive(false);
          }
        }}
        onDrop={onDrop}
        className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-7 text-center transition ${
          dragActive
            ? "border-indigo-400 bg-indigo-500/10"
            : "border-night-600 bg-night-850 hover:border-indigo-500/60 hover:bg-night-800"
        } ${disabled ? "pointer-events-none opacity-40" : ""}`}
      >
        <CloudUpload
          className={`h-7 w-7 ${dragActive ? "text-indigo-300" : "text-indigo-400"}`}
          aria-hidden="true"
        />
        <p className="text-sm font-medium text-slate-200">
          Drag &amp; drop your audio here
        </p>
        <p className="text-xs text-slate-500">
          or{" "}
          <span className="font-medium text-indigo-400 underline underline-offset-2">
            browse files
          </span>
        </p>
        <p className="mt-1 text-[11px] text-slate-600">
          MP3, WAV, M4A, WEBM (OGG also accepted) · max 25 MB
        </p>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPTED_AUDIO_INPUT_VALUE}
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={(e) => handleFiles(e.target.files)}
        />
      </div>

      {error && (
        <div
          role="alert"
          className="mt-2.5 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs leading-5 text-rose-200"
        >
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss upload error"
            className="rounded p-0.5 text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-700"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}