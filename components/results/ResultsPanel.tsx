"use client";

/** Results shell: meeting header and the three useful parts of the record. */

import { useState } from "react";
import { Clock, FileText, ListChecks, Mic, Plus, ScrollText, UploadCloud } from "lucide-react";
import type { SavedMeeting } from "@/lib/types";
import { LANGUAGE_MODE_META, OUTPUT_LANGUAGE_META } from "@/lib/types";
import { formatDuration, meetingTitle } from "@/lib/format";
import SummaryTab from "./SummaryTab";
import TranscriptTab from "./TranscriptTab";
import MinutesTab from "./MinutesTab";
import MeetingShareBar from "./MeetingShareBar";

type ResultsTabId = "summary" | "transcript" | "minutes";

const TABS: { id: ResultsTabId; label: string; icon: typeof FileText }[] = [
  { id: "summary", label: "Overview", icon: ListChecks },
  { id: "transcript", label: "Dialogue", icon: FileText },
  { id: "minutes", label: "Minutes", icon: ScrollText },
];

interface ResultsPanelProps {
  meeting: SavedMeeting;
  onNewMeeting: () => void;
}

export default function ResultsPanel({ meeting, onNewMeeting }: ResultsPanelProps) {
  const [activeTab, setActiveTab] = useState<ResultsTabId>("summary");
  const { result } = meeting;
  const SourceIcon = meeting.source === "recording" ? Mic : UploadCloud;

  return (
    <section aria-label="Meeting results" className="rounded-2xl border border-night-700 bg-night-900 p-4 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-night-700 pb-4">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-violet-400">Meeting record</p>
          <h2 className="mt-1 truncate font-serif text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
            {meetingTitle(meeting.createdAt)}
          </h2>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-500">
            <span><span className="text-slate-400">Spoken</span> · {LANGUAGE_MODE_META[meeting.languageMode].name}</span>
            <span><span className="text-slate-400">Notes</span> · {OUTPUT_LANGUAGE_META[meeting.outputLanguage].shortName}</span>
            <span className="inline-flex items-center gap-1"><SourceIcon className="h-3 w-3" aria-hidden="true" />{meeting.source === "recording" ? "Recording" : "Upload"}</span>
            {typeof meeting.audioDurationSec === "number" && meeting.audioDurationSec > 0 && (
              <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" aria-hidden="true" />{formatDuration(meeting.audioDurationSec)}</span>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onNewMeeting}
          className="no-print inline-flex items-center gap-1.5 rounded-lg border border-night-600 bg-night-850 px-3 py-2 text-xs font-medium text-slate-400 transition hover:bg-night-800 hover:text-slate-200"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          New meeting
        </button>
      </div>

      <div role="tablist" aria-label="Meeting result sections" className="no-print mt-4 flex gap-4 border-b border-night-700">
        {TABS.map(({ id, label, icon: Icon }) => {
          const selected = activeTab === id;
          const tabLabel = id === "minutes" && meeting.outputLanguage === "english" ? "Meeting minutes" : label;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`tab-${id}`}
              aria-selected={selected}
              aria-controls={`panel-${id}`}
              onClick={() => setActiveTab(id)}
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-1 py-2.5 text-xs font-medium transition ${selected ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-200"}`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {tabLabel}
              {id === "summary" && result.actionItems.length > 0 && (
                <span className="ml-0.5 rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] text-indigo-700">
                  {result.actionItems.length}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" id={`panel-${activeTab}`} aria-labelledby={`tab-${activeTab}`} className="mt-5">
        {activeTab === "summary" && (
          <SummaryTab summary={result.summary} keyPoints={result.keyPoints} actionItems={result.actionItems} />
        )}
        {activeTab === "transcript" && <TranscriptTab transcript={result.cleanedTranscript} />}
        {activeTab === "minutes" && <MinutesTab minutes={result.baithakMinutes} meeting={meeting} />}
      </div>

      <MeetingShareBar meeting={meeting} />

      <p className="mt-4 border-t border-night-700 pt-3 text-[10px] leading-4 text-slate-500">
        Check important names, dates, and decisions against the recording before sharing.
      </p>
    </section>
  );
}
