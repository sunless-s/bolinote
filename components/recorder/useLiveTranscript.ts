"use client";

/** Best-effort, temporary live speech preview via the browser's SpeechRecognition API. */

import { useEffect, useRef, useState } from "react";
import type { LanguageMode } from "@/lib/types";
import { liveRecognitionLanguage } from "@/lib/live-transcript";

export type LiveTranscriptStatus =
  | "off"
  | "ready"
  | "starting"
  | "listening"
  | "paused"
  | "unsupported"
  | "error";

export interface LiveTranscriptState {
  status: LiveTranscriptStatus;
  finalText: string;
  interimText: string;
  error: string | null;
}

export const EMPTY_LIVE_TRANSCRIPT: LiveTranscriptState = {
  status: "off",
  finalText: "",
  interimText: "",
  error: null,
};

interface SpeechAlternativeLike {
  transcript: string;
}

interface SpeechResultLike extends ArrayLike<SpeechAlternativeLike> {
  isFinal: boolean;
}

interface SpeechResultEventLike extends Event {
  resultIndex: number;
  results: ArrayLike<SpeechResultLike>;
}

interface SpeechErrorEventLike extends Event {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: SpeechErrorEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
type SpeechWindow = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

function errorMessage(code: string): string {
  if (code === "not-allowed" || code === "service-not-allowed") {
    return "The browser did not allow live speech recognition. Recording can continue; the final transcript is made after you stop.";
  }
  if (code === "language-not-supported") {
    return "Your browser does not support this language for live preview. Recording can continue; the final transcript is made after you stop.";
  }
  if (code === "network") {
    return "The browser's speech service could not be reached. Recording can continue; the final transcript is made after you stop.";
  }
  return "Live speech recognition stopped. Your audio recording is unaffected.";
}

export function useLiveTranscript({
  enabled,
  recording,
  languageMode,
  onChange,
}: {
  enabled: boolean;
  recording: boolean;
  languageMode: LanguageMode;
  onChange?: (state: LiveTranscriptState) => void;
}): LiveTranscriptState {
  const [state, setState] = useState<LiveTranscriptState>(EMPTY_LIVE_TRANSCRIPT);
  const finalTextRef = useRef("");
  const shouldRunRef = useRef(false);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!enabled) {
      shouldRunRef.current = false;
      finalTextRef.current = "";
      if (restartTimerRef.current !== null) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      setState(EMPTY_LIVE_TRANSCRIPT);
      return;
    }

    if (!recording) {
      shouldRunRef.current = false;
      if (restartTimerRef.current !== null) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      setState((previous) => ({
        ...previous,
        status:
          previous.status === "unsupported" || previous.status === "error"
            ? previous.status
            : previous.finalText || previous.interimText
              ? "paused"
              : "ready",
      }));
      return;
    }

    const speechWindow = window as SpeechWindow;
    const Constructor = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Constructor) {
      shouldRunRef.current = false;
      setState((previous) => ({
        ...previous,
        status: "unsupported",
        interimText: "",
        error: "Live speech preview is not available in this browser. Recording still works normally.",
      }));
      return;
    }

    let disposed = false;
    let currentRecognition: SpeechRecognitionLike | null = null;
    shouldRunRef.current = true;

    const startRecognition = () => {
      if (disposed || !shouldRunRef.current) return;
      let recognition: SpeechRecognitionLike;
      try {
        recognition = new Constructor();
      } catch {
        shouldRunRef.current = false;
        setState((previous) => ({
          ...previous,
          status: "error",
          interimText: "",
          error: "The browser could not start live speech recognition. Your recording is unaffected.",
        }));
        return;
      }

      currentRecognition = recognition;
      const finalizedResultIndexes = new Set<number>();
      recognition.lang = liveRecognitionLanguage(languageMode);
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      recognition.onstart = () => {
        setState((previous) => ({ ...previous, status: "listening", error: null }));
      };
      recognition.onresult = (event) => {
        let interimText = "";
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index];
          const text = result?.[0]?.transcript?.trim();
          if (!text) continue;
          if (result.isFinal) {
            if (finalizedResultIndexes.has(index)) continue;
            finalizedResultIndexes.add(index);
            finalTextRef.current = [finalTextRef.current, text].filter(Boolean).join(" ");
          } else {
            interimText = [interimText, text].filter(Boolean).join(" ");
          }
        }
        setState((previous) => ({
          ...previous,
          status: "listening",
          finalText: finalTextRef.current,
          interimText,
          error: null,
        }));
      };
      recognition.onerror = (event) => {
        if (event.error === "no-speech" || event.error === "aborted") return;
        shouldRunRef.current = false;
        setState((previous) => ({
          ...previous,
          status: "error",
          interimText: "",
          error: errorMessage(event.error),
        }));
      };
      recognition.onend = () => {
        if (disposed || !shouldRunRef.current) return;
        setState((previous) => ({ ...previous, status: "starting", interimText: "" }));
        restartTimerRef.current = setTimeout(startRecognition, 300);
      };

      try {
        recognition.start();
      } catch {
        shouldRunRef.current = false;
        setState((previous) => ({
          ...previous,
          status: "error",
          interimText: "",
          error: "The browser could not connect to live speech recognition. Your recording is unaffected.",
        }));
      }
    };

    setState((previous) => ({
      ...previous,
      status: "starting",
      interimText: "",
      error: null,
    }));
    startRecognition();

    return () => {
      disposed = true;
      shouldRunRef.current = false;
      if (restartTimerRef.current !== null) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      if (currentRecognition) {
        currentRecognition.onstart = null;
        currentRecognition.onend = null;
        currentRecognition.onresult = null;
        currentRecognition.onerror = null;
        try {
          currentRecognition.abort();
        } catch {
          /* recognition may already have stopped */
        }
      }
    };
  }, [enabled, recording, languageMode]);

  useEffect(() => {
    onChangeRef.current?.(state);
  }, [state]);

  return state;
}
