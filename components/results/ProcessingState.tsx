"use client";

/** A calm, honest status while transcription and analysis are in progress. */

import { LoaderCircle } from "lucide-react";

const WORK_STEPS = ["Transcribing the recording", "Tidying and organizing the notes"];

export default function ProcessingState() {
  return (
    <section
      aria-label="Processing meeting"
      aria-live="polite"
      className="min-h-[27rem] rounded-2xl border border-night-700 bg-night-900 p-5 sm:p-7"
    >
      <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-violet-400">
        A little patience
      </p>
      <div className="mt-7 flex items-start gap-3">
        <span className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-night-600 bg-night-850">
          <LoaderCircle className="h-4 w-4 animate-spin text-indigo-600" aria-hidden="true" />
        </span>
        <div>
          <h2 className="font-serif text-2xl font-medium tracking-tight text-slate-50 sm:text-3xl">
            Finding the shape of the conversation.
          </h2>
          <p className="mt-2 max-w-lg text-sm leading-6 text-slate-500">
            We’re transcribing first, then organizing the discussion into notes. Longer recordings can take a little more time.
          </p>
        </div>
      </div>

      <ol className="mt-8 border-l border-night-700 pl-5">
        {WORK_STEPS.map((step, index) => (
          <li key={step} className="relative pb-6 last:pb-0">
            <span className={`absolute -left-[1.62rem] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border text-[10px] ${index === 0 ? "border-indigo-500 bg-indigo-50 text-indigo-600" : "border-night-600 bg-night-850 text-slate-500"}`}>
              {index + 1}
            </span>
            <span className={`text-sm ${index === 0 ? "font-medium text-slate-200" : "text-slate-500"}`}>
              {step}
            </span>
          </li>
        ))}
      </ol>

      <p className="mt-8 text-xs text-slate-500">You can leave this tab open; your audio stays in this browser.</p>
    </section>
  );
}
