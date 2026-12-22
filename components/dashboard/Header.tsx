import { AudioLines, Languages } from "lucide-react";

export default function Header() {
  return (
    <header className="no-print border-b border-night-700 bg-night-900/85">
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
        <div className="flex items-center gap-3">
          <div
            aria-hidden="true"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-night-600 bg-night-850"
          >
            <AudioLines className="h-5 w-5 text-violet-400" />
          </div>
          <div className="leading-tight">
            <p className="font-serif text-xl font-semibold tracking-tight text-slate-50">
              BoliNote
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              Meeting notes for Nepali-speaking teams
            </p>
          </div>
        </div>
        <p className="hidden items-center gap-2 text-xs text-slate-500 sm:flex">
          <Languages className="h-3.5 w-3.5 text-violet-400" aria-hidden="true" />
          Nepali <span aria-hidden="true">·</span> Nepanglish <span aria-hidden="true">·</span> English
        </p>
      </div>
    </header>
  );
}
