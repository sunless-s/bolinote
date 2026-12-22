"use client";

/** Quiet, paper-like welcome state shown before a meeting is processed. */

const STEPS = [
  "A cleaned transcript you can read and share",
  "The decisions and discussion worth keeping",
  "Clear owners, dates, and next steps",
];

export default function EmptyState() {
  return (
    <section
      aria-label="No meeting processed yet"
      className="min-h-[27rem] rounded-2xl border border-night-700 bg-night-900 p-5 sm:p-7"
    >
      <div className="flex items-center justify-between gap-3 border-b border-night-700 pb-4">
        <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-violet-400">
          Step 03 · Your notes
        </p>
        <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
          Ready when you are
        </span>
      </div>

      <div className="grid gap-7 py-7 md:grid-cols-[minmax(0,1fr)_210px] md:items-center md:gap-10">
        <div>
          <p className="text-xs font-medium text-slate-500">For the details you don’t want to lose</p>
          <h2 className="mt-2 max-w-lg font-serif text-3xl font-medium leading-tight tracking-tight text-slate-50 sm:text-4xl">
            Be present in the meeting. We’ll help with the notes.
          </h2>
          <p className="mt-3 max-w-lg text-sm leading-6 text-slate-500">
            Choose Record or Upload on the left. We’ll turn the conversation into something you can come back to.
          </p>

          <ol className="mt-6 space-y-3">
            {STEPS.map((step, index) => (
              <li key={step} className="flex items-start gap-3 text-sm text-slate-400">
                <span className="mt-0.5 font-mono text-[11px] text-violet-400">0{index + 1}</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </div>

        <aside
          aria-hidden="true"
          className="relative mx-auto w-full max-w-[190px] rotate-[1.5deg] border border-night-600 bg-[#fffefb] p-4 shadow-[0_12px_28px_-20px_rgba(46,55,43,0.5)]"
        >
          <div className="absolute -top-2 right-5 h-5 w-10 rotate-2 border border-[#c9aa80]/70 bg-[#efe1ca]/75" />
          <p className="text-[9px] font-semibold uppercase tracking-[0.18em] text-violet-400">Meeting notes</p>
          <p className="mt-4 font-serif text-lg leading-6 text-slate-200">
            Listen closely.<br />
            Keep what matters.
          </p>
          <div className="mt-5 space-y-2.5">
            <div className="h-px w-full bg-night-700" />
            <div className="h-px w-4/5 bg-night-700" />
            <div className="h-px w-11/12 bg-night-700" />
          </div>
          <p className="mt-5 text-[9px] text-slate-500">BoliNote · working copy</p>
        </aside>
      </div>
    </section>
  );
}
