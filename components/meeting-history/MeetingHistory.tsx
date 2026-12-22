"use client";

/** Compact, collapsible browser history for processed meetings. */

import { useState } from "react";
import { Check, ChevronDown, Clock, History, Mic, Plus, Trash2, UploadCloud, X } from "lucide-react";
import type { SavedMeeting } from "@/lib/types";
import { LANGUAGE_MODE_META, OUTPUT_LANGUAGE_META } from "@/lib/types";
import { formatDateTime, formatDuration, meetingTitle } from "@/lib/format";

interface MeetingHistoryProps {
  meetings: SavedMeeting[];
  activeId: string | null;
  onOpen: (meeting: SavedMeeting) => void;
  onDelete: (id: string) => void;
  onNew: () => void;
  hydrated?: boolean;
}

export default function MeetingHistory({
  meetings,
  activeId,
  onOpen,
  onDelete,
  onNew,
  hydrated = true,
}: MeetingHistoryProps) {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  return (
    <section aria-label="Meeting history" className="rounded-xl border border-night-700 bg-night-900 px-3.5 py-3">
      <div className="flex items-start justify-between gap-3">
        <details className="group min-w-0 flex-1">
          <summary className="flex cursor-pointer list-none items-center gap-2 py-1 text-sm font-semibold text-slate-200 marker:hidden">
            <History className="h-4 w-4 shrink-0 text-violet-400" aria-hidden="true" />
            <span>Recent meetings</span>
            {meetings.length > 0 && (
              <span className="rounded-full bg-night-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                {meetings.length}
              </span>
            )}
            <ChevronDown className="ml-auto h-3.5 w-3.5 text-slate-500 transition group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="mt-3 border-t border-night-700 pt-2">
            {!hydrated ? (
              <p className="py-2 text-xs text-slate-500">Loading saved meetings…</p>
            ) : meetings.length === 0 ? (
              <p className="py-2 text-xs leading-5 text-slate-500">
                Processed meetings will appear here. They stay in this browser only.
              </p>
            ) : (
              <ul className="max-h-72 divide-y divide-night-700 overflow-y-auto">
                {meetings.map((meeting) => {
                  const SourceIcon = meeting.source === "recording" ? Mic : UploadCloud;
                  const isActive = meeting.id === activeId;
                  const isConfirming = confirmingId === meeting.id;
                  return (
                    <li key={meeting.id} className="flex items-center gap-2 py-2">
                      <button
                        type="button"
                        onClick={() => onOpen(meeting)}
                        aria-label={`Open ${meetingTitle(meeting.createdAt)}`}
                        aria-current={isActive ? "true" : undefined}
                        className={`flex min-w-0 flex-1 items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition ${isActive ? "bg-indigo-50" : "hover:bg-night-850"}`}
                      >
                        <SourceIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-slate-200">
                            {meetingTitle(meeting.createdAt)}
                          </span>
                          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] leading-4 text-slate-500">
                            <span>{formatDateTime(meeting.createdAt)}</span>
                            <span>Spoken: {LANGUAGE_MODE_META[meeting.languageMode].name}</span>
                            <span>Notes: {OUTPUT_LANGUAGE_META[meeting.outputLanguage].shortName}</span>
                            {typeof meeting.audioDurationSec === "number" && meeting.audioDurationSec > 0 && (
                              <span className="inline-flex items-center gap-0.5">
                                <Clock className="h-2.5 w-2.5" aria-hidden="true" />
                                {formatDuration(meeting.audioDurationSec)}
                              </span>
                            )}
                          </span>
                        </span>
                      </button>

                      {isConfirming ? (
                        <span className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              onDelete(meeting.id);
                              setConfirmingId(null);
                            }}
                            aria-label="Confirm delete"
                            className="rounded-md border border-rose-500/40 p-1.5 text-rose-300 hover:bg-rose-50"
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingId(null)}
                            aria-label="Cancel delete"
                            className="rounded-md border border-night-600 p-1.5 text-slate-500 hover:bg-night-850"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmingId(meeting.id)}
                          aria-label={`Delete ${meetingTitle(meeting.createdAt)}`}
                          className="shrink-0 rounded-md p-1.5 text-slate-500 transition hover:bg-rose-50 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </details>

        <button
          type="button"
          onClick={onNew}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-night-600 bg-night-850 px-2.5 py-1.5 text-[11px] font-medium text-slate-400 transition hover:bg-night-800 hover:text-slate-200"
        >
          <Plus className="h-3 w-3" aria-hidden="true" />
          New
        </button>
      </div>
      <p className="mt-2 text-[10px] leading-4 text-slate-500">
        Stored in this browser only · audio is not saved
      </p>
    </section>
  );
}
