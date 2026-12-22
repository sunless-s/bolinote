"use client";

/** Summary, discussion points, and practical next steps. */

import type { ActionItem } from "@/lib/types";

interface SummaryTabProps {
  summary: string;
  keyPoints: string[];
  actionItems: ActionItem[];
}

export default function SummaryTab({
  summary,
  keyPoints,
  actionItems,
}: SummaryTabProps) {
  return (
    <div className="space-y-7">
      <section aria-label="Meeting overview" className="border-l-2 border-violet-400 pl-4">
        <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-violet-400">Overview</p>
        <p className="mt-2 max-w-3xl whitespace-pre-wrap font-serif text-lg leading-8 text-slate-200">
          {summary}
        </p>
      </section>

      <section aria-label="Key discussion points">
        <div className="flex items-baseline justify-between gap-3 border-b border-night-700 pb-2">
          <h3 className="text-sm font-semibold text-slate-200">What was discussed</h3>
          <span className="text-[10px] uppercase tracking-[0.12em] text-slate-500">Key points</span>
        </div>
        {keyPoints.length > 0 ? (
          <ol className="mt-1 divide-y divide-night-700">
            {keyPoints.map((point, index) => (
              <li key={`${index}-${point.slice(0, 24)}`} className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-2 py-3 text-sm leading-6">
                <span aria-hidden="true" className="pt-0.5 font-mono text-[11px] text-violet-400">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="whitespace-pre-wrap text-slate-300">{point}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="py-3 text-sm text-slate-500">No key points were extracted from this meeting.</p>
        )}
      </section>

      <section aria-label="Action items">
        <div className="flex items-baseline justify-between gap-3 border-b border-night-700 pb-2">
          <h3 className="text-sm font-semibold text-slate-200">What happens next</h3>
          <span className="text-[10px] uppercase tracking-[0.12em] text-slate-500">
            {actionItems.length} {actionItems.length === 1 ? "action" : "actions"}
          </span>
        </div>
        {actionItems.length > 0 ? (
          <ul className="divide-y divide-night-700">
            {actionItems.map((item, index) => (
              <li key={`${index}-${item.task.slice(0, 24)}`} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(8rem,0.55fr)] sm:items-start sm:gap-5">
                <p className="text-sm font-medium leading-6 text-slate-200">{item.task}</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
                  <span><span className="text-slate-400">Owner</span> · {item.owner}</span>
                  <span><span className="text-slate-400">Due</span> · {item.deadline}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-3 text-sm text-slate-500">No explicit action items were identified.</p>
        )}
      </section>
    </div>
  );
}
