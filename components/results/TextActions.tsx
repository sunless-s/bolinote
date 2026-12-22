"use client";

/** Copy / download helpers used across result tabs. */

import { useState } from "react";
import { Check, Copy, Download } from "lucide-react";
import { copyToClipboard, downloadTextFile } from "@/lib/format";

export function CopyButton({
  getText,
  label = "Copy",
}: {
  getText: () => string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyToClipboard(getText());
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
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
      {copied ? "Copied!" : label}
    </button>
  );
}

export function DownloadButton({
  filename,
  getText,
}: {
  filename: string;
  getText: () => string;
}) {
  return (
    <button
      type="button"
      onClick={() => downloadTextFile(filename, getText())}
      className="inline-flex items-center gap-1.5 rounded-lg border border-night-600 bg-night-800 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-indigo-500/50 hover:text-indigo-200"
    >
      <Download className="h-3.5 w-3.5" aria-hidden="true" />
      Download .txt
    </button>
  );
}