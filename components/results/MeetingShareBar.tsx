"use client";

/**
 * Share bar for a finished meeting: export the notes as a Word document, a
 * standalone web page, or plain text — and copy a ready-to-paste WhatsApp /
 * email brief so the meeting holder can forward it to everyone who missed it.
 */

import { useCallback, useState } from "react";
import {
  Check,
  Copy,
  Download,
  FileText,
  Globe,
  Loader2,
  Mail,
  Share2,
  TriangleAlert,
} from "lucide-react";
import {
  buildMeetingDocx,
  buildMeetingDocument,
  buildShareMessage,
  downloadBlob,
  meetingFileBase,
  type MeetingDocumentInput,
} from "@/lib/exporters";
import { copyToClipboard, formatDuration } from "@/lib/format";
import { LANGUAGE_MODE_META, type SavedMeeting } from "@/lib/types";

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

interface MeetingShareBarProps {
  meeting: SavedMeeting;
}

export default function MeetingShareBar({ meeting }: MeetingShareBarProps) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<"docx" | "html" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const documentInput = useCallback((): MeetingDocumentInput => {
    const dateLabel = new Date(meeting.createdAt).toLocaleDateString("en-GB", {
      dateStyle: "long",
    });
    return {
      title: `${meeting.outputLanguage === "english" ? "Meeting notes" : meeting.outputLanguage === "nepali" ? "बैठक विवरण" : "बैठक विवरण / Meeting notes"} — ${dateLabel}`,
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
  }, [meeting]);

  const handleDocx = useCallback(async () => {
    setError(null);
    setBusy("docx");
    try {
      const blob = await buildMeetingDocx(documentInput());
      downloadBlob(`${meetingFileBase(meeting.createdAt)}.docx`, blob);
    } catch {
      setError("Could not build the Word document in this browser. Try the web page or text export.");
    } finally {
      setBusy(null);
    }
  }, [documentInput, meeting.createdAt]);

  const handleHtml = useCallback(() => {
    setError(null);
    try {
      const html = buildMeetingDocument(documentInput());
      downloadBlob(
        `${meetingFileBase(meeting.createdAt)}.html`,
        new Blob([html], { type: "text/html;charset=utf-8" }),
      );
    } catch {
      setError("Could not build the shareable page in this browser.");
    }
  }, [documentInput, meeting.createdAt]);

  const handleCopyMessage = useCallback(async () => {
    const ok = await copyToClipboard(buildShareMessage(meeting));
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } else {
      setError("Clipboard is blocked in this browser — select the text manually instead.");
    }
  }, [meeting]);

  return (
    <div className="no-print mt-5 border-t border-night-700 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
          <Share2 className="h-4 w-4 text-indigo-400" aria-hidden="true" />
          Share these notes
        </h3>
        <span className="text-[11px] text-slate-500">
          Send to people who missed the meeting
        </span>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void handleDocx()}
          disabled={busy !== null}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy === "docx" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          Word document (.docx)
        </button>

        <button
          type="button"
          onClick={handleHtml}
          className="inline-flex items-center gap-1.5 rounded-lg border border-night-600 bg-night-800 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-indigo-500/50 hover:text-indigo-200"
        >
          <Globe className="h-3.5 w-3.5" aria-hidden="true" />
          Web page (.html)
        </button>

        <button
          type="button"
          onClick={() => void handleCopyMessage()}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition ${
            copied
              ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-300"
              : "border-night-600 bg-night-800 text-slate-300 hover:border-indigo-500/50 hover:text-indigo-200"
          }`}
        >
          {copied ? (
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {copied ? "Copied!" : "Copy for WhatsApp / email"}
        </button>
      </div>

      <p className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
        <span className="inline-flex items-center gap-1">
          <FileText className="h-3 w-3" aria-hidden="true" /> Word file opens in
          MS Word / Google Docs
        </span>
        <span className="inline-flex items-center gap-1">
          <Mail className="h-3 w-3" aria-hidden="true" /> The copied brief is
          ready to paste anywhere
        </span>
      </p>

      {error && (
        <p
          role="alert"
          className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200"
        >
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
    </div>
  );
}
