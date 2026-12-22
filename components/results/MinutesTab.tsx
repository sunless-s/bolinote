"use client";

/** Tab 3 — Formal Nepali meeting minutes (बैठक पुस्तिका) with print + Word export. */

import { useState } from "react";
import { BookOpenText, Download, Loader2, Printer } from "lucide-react";
import { CopyButton, DownloadButton } from "./TextActions";
import {
  buildMeetingDocx,
  downloadBlob,
  meetingFileBase,
  type MeetingDocumentInput,
} from "@/lib/exporters";
import { formatDuration } from "@/lib/format";
import { LANGUAGE_MODE_META, type SavedMeeting } from "@/lib/types";

interface MinutesTabProps {
  minutes: string;
  meeting?: SavedMeeting;
}

export default function MinutesTab({ minutes, meeting }: MinutesTabProps) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const handleDocx = async () => {
    if (!meeting) return;
    setBusy(true);
    setFailed(false);
    try {
      const input: MeetingDocumentInput = {
        title: `${meeting.outputLanguage === "english" ? "Meeting minutes" : "बैठक पुस्तिका"} — ${new Date(meeting.createdAt).toLocaleDateString("en-GB", {
          dateStyle: "long",
        })}`,
        createdAt: meeting.createdAt,
        languageModeName: LANGUAGE_MODE_META[meeting.languageMode].name,
        languageModeHint: LANGUAGE_MODE_META[meeting.languageMode].hint,
        outputLanguage: meeting.outputLanguage,
        sourceLabel: meeting.source === "recording" ? "Live recording" : "Uploaded audio",
        durationLabel:
          meeting.audioDurationSec && meeting.audioDurationSec > 0
            ? formatDuration(meeting.audioDurationSec)
            : undefined,
        analysis: meeting.result,
      };
      const blob = await buildMeetingDocx(input);
      downloadBlob(`${meetingFileBase(meeting.createdAt)}.docx`, blob);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="no-print flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-xs text-slate-500">
          <BookOpenText className="h-3.5 w-3.5 text-violet-400" aria-hidden="true" />
          {meeting?.outputLanguage === "english"
            ? "Formal English meeting minutes"
            : "औपचारिक नेपाली बैठक पुस्तिका"}
        </p>
        <div className="flex flex-wrap gap-2">
          <CopyButton getText={() => minutes} />
          <DownloadButton
            filename={meeting?.outputLanguage === "english" ? "bolinote-meeting-minutes.txt" : "bolinote-baithak-pustika.txt"}
            getText={() => minutes}
          />
          {meeting && (
            <button
              type="button"
              onClick={() => void handleDocx()}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-1.5 text-xs font-medium text-indigo-200 transition hover:border-indigo-400/60 hover:bg-indigo-500/20 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Download .docx
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-night-600 bg-night-800 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-indigo-500/50 hover:text-indigo-200"
          >
            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
            Print
          </button>
        </div>
      </div>
      {failed && (
        <p
          role="alert"
          className="no-print mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200"
        >
          Could not build the Word file in this browser. The .txt export and Print
          (save as PDF) still work.
        </p>
      )}
      <div
        id="minutes-sheet"
        className="mt-3 max-h-[55vh] overflow-y-auto whitespace-pre-wrap rounded-xl border border-night-700 bg-night-850 p-5 text-sm leading-8 text-slate-200"
      >
        {minutes}
      </div>
      <p className="no-print mt-2 text-[11px] text-slate-600">
        Tip: Download .docx to send editable notes, or use Print to make a clean
        paper/PDF copy.
      </p>
    </div>
  );
}
