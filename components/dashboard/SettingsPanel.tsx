"use client";

/** Compact, plain-language controls for recognition, written output, and audio handling. */

import type { LanguageMode, OutputLanguage } from "@/lib/types";
import {
  LANGUAGE_MODES,
  LANGUAGE_MODE_META,
  OUTPUT_LANGUAGES,
  OUTPUT_LANGUAGE_META,
} from "@/lib/types";

interface SettingsPanelProps {
  languageMode: LanguageMode;
  onLanguageModeChange: (mode: LanguageMode) => void;
  outputLanguage: OutputLanguage;
  onOutputLanguageChange: (language: OutputLanguage) => void;
  privacyDelete: boolean;
  onPrivacyDeleteChange: (value: boolean) => void;
  disabled?: boolean;
}

export default function SettingsPanel({
  languageMode,
  onLanguageModeChange,
  outputLanguage,
  onOutputLanguageChange,
  privacyDelete,
  onPrivacyDeleteChange,
  disabled = false,
}: SettingsPanelProps) {
  return (
    <div className={`space-y-4 ${disabled ? "opacity-60" : ""}`}>
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-violet-400">
          Step 02 · Language
        </p>
        <h3 className="mt-1 text-base font-semibold text-slate-100">
          Set how we listen and write
        </h3>
      </div>

      <label className="block">
        <span className="flex items-baseline justify-between gap-2 text-sm font-semibold text-slate-300">
          <span>Spoken language</span>
          <span className="font-normal text-slate-500">Recognition hint</span>
        </span>
        <select
          value={languageMode}
          disabled={disabled}
          onChange={(event) => onLanguageModeChange(event.target.value as LanguageMode)}
          className="mt-1.5 w-full rounded-lg border border-night-600 bg-night-900 px-3 py-2.5 text-sm text-slate-200 shadow-sm transition focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed"
        >
          {LANGUAGE_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {LANGUAGE_MODE_META[mode].name}
            </option>
          ))}
        </select>
        <span className="mt-1.5 block text-xs leading-5 text-slate-500">
          {LANGUAGE_MODE_META[languageMode].hint}
        </span>
      </label>

      <label className="block">
        <span className="flex items-baseline justify-between gap-2 text-sm font-semibold text-slate-300">
          <span>Write the notes in</span>
          <span className="font-normal text-slate-500">Output language</span>
        </span>
        <select
          value={outputLanguage}
          disabled={disabled}
          onChange={(event) => onOutputLanguageChange(event.target.value as OutputLanguage)}
          className="mt-1.5 w-full rounded-lg border border-night-600 bg-night-900 px-3 py-2.5 text-sm text-slate-200 shadow-sm transition focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed"
        >
          {OUTPUT_LANGUAGES.map((language) => (
            <option key={language} value={language}>
              {OUTPUT_LANGUAGE_META[language].name}
            </option>
          ))}
        </select>
        <span className="mt-1.5 block text-xs leading-5 text-slate-500">
          {OUTPUT_LANGUAGE_META[outputLanguage].hint} This setting does not change speech recognition.
        </span>
      </label>

      <div className="border-t border-night-700 pt-3">
        <label className="flex cursor-pointer items-start gap-2.5">
          <input
            type="checkbox"
            checked={privacyDelete}
            disabled={disabled}
            onChange={(event) => onPrivacyDeleteChange(event.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-600"
          />
          <span>
            <span className="block text-sm font-semibold text-slate-300">
              Remove audio from this tab after processing
            </span>
            <span className="mt-0.5 block text-xs leading-5 text-slate-500">
              Audio is never included in meeting history.
            </span>
          </span>
        </label>
        <details className="mt-2 pl-[1.625rem] text-xs leading-5 text-slate-500">
          <summary className="w-fit cursor-pointer decoration-dotted underline underline-offset-2">
            How audio is handled
          </summary>
          <p className="mt-1.5 max-w-sm">
            BoliNote does not store audio on its server. Groq and Google process the audio under their own data policies; BoliNote cannot request provider-side deletion.
          </p>
        </details>
      </div>
    </div>
  );
}
