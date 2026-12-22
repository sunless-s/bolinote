"use client";

/** Tab — cleaned transcript arranged as dialogue where speaker turns are clear. */

import { FileText } from "lucide-react";
import { CopyButton, DownloadButton } from "./TextActions";

interface TranscriptTabProps {
  transcript: string;
}

export default function TranscriptTab({ transcript }: TranscriptTabProps) {
  const charCount = transcript.length;
  const wordCount = transcript.trim() ? transcript.trim().split(/\s+/).length : 0;

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-xs font-semibold text-slate-300">
            <FileText className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
            Dialogue transcript
          </p>
          <p className="mt-1 text-[10px] leading-4 text-slate-500">
            Speaker labels are neutral and best-effort, based on the transcript.
          </p>
          <p className="mt-1 text-[10px] text-slate-500">
            {charCount.toLocaleString()} characters · {wordCount.toLocaleString()} words
          </p>
        </div>
        <div className="flex gap-2">
          <CopyButton getText={() => transcript} />
          <DownloadButton filename="bolinote-dialogue-transcript.txt" getText={() => transcript} />
        </div>
      </div>
      <div className="mt-3 max-h-[55vh] overflow-y-auto whitespace-pre-wrap rounded-lg border border-night-700 bg-night-850 p-4 text-sm leading-7 text-slate-300">
        {transcript}
      </div>
    </div>
  );
}
