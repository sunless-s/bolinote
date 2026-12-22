"use client";

/**
 * MediaRecorder-based microphone recording hook.
 *
 * - Handles permission errors, unsupported browsers/formats and empty results.
 * - Prevents overlapping recordings via a SYNCHRONOUS status guard (React
 *   state updates are async, so a state-only guard would let a fast double
 *   click start two recordings and leak the first microphone stream).
 * - Exposes an AnalyserNode so the UI can draw a real-time waveform.
 * - Always releases microphone tracks and closes the AudioContext.
 */

import { useCallback, useEffect, useRef, useState } from "react";

export type RecorderStatus = "idle" | "requesting" | "recording" | "paused";

export interface RecorderState {
  status: RecorderStatus;
  error: string | null;
  elapsedSec: number;
}

interface MimeCandidate {
  mime: string;
  ext: string;
}

/** Preferred order — all of these are accepted by Groq Whisper. */
const MIME_CANDIDATES: MimeCandidate[] = [
  { mime: "audio/webm;codecs=opus", ext: "webm" },
  { mime: "audio/webm", ext: "webm" },
  { mime: "audio/mp4", ext: "m4a" },
  { mime: "audio/ogg;codecs=opus", ext: "ogg" },
  { mime: "audio/ogg", ext: "ogg" },
];

function pickMimeCandidate(): MimeCandidate | null {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined") {
    return null;
  }
  for (const candidate of MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(candidate.mime)) return candidate;
    } catch {
      /* keep trying */
    }
  }
  return null;
}

export interface UseAudioRecorder {
  state: RecorderState;
  analyserRef: React.RefObject<AnalyserNode | null>;
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  dismissError: () => void;
}

export function useAudioRecorder(
  onComplete: (file: File, durationSec: number) => void,
): UseAudioRecorder {
  const [state, setState] = useState<RecorderState>({
    status: "idle",
    error: null,
    elapsedSec: 0,
  });

  // Synchronous mirror of `state.status` — updated immediately (never waits
  // for a re-render) so start/pause/resume/stop guards are race-free.
  const statusRef = useRef<RecorderStatus>("idle");

  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef(0); // ms timestamp when the current run segment began
  const accumulatedMsRef = useRef(0); // completed (non-paused) ms before the current segment
  const cancelledRef = useRef(false);
  const busyRef = useRef(false); // synchronous lock for the async start() window

  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const setStatus = useCallback((status: RecorderStatus) => {
    statusRef.current = status;
    setState((prev) => (prev.status === status ? prev : { ...prev, status }));
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const releaseStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const closeAudio = useCallback(() => {
    analyserRef.current = null;
    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx && ctx.state !== "closed") {
      ctx.close().catch(() => undefined);
    }
  }, []);

  const currentElapsedMs = useCallback(() => {
    const running = startedAtRef.current ? Date.now() - startedAtRef.current : 0;
    return accumulatedMsRef.current + running;
  }, []);

  const startTimer = useCallback(() => {
    clearTimer();
    timerRef.current = setInterval(() => {
      const elapsedSec = Math.floor(currentElapsedMs() / 1000);
      setState((prev) =>
        prev.elapsedSec === elapsedSec ? prev : { ...prev, elapsedSec },
      );
    }, 250);
  }, [clearTimer, currentElapsedMs]);

  const start = useCallback(async () => {
    // Synchronous guards: no overlapping recordings, ever.
    if (busyRef.current || statusRef.current !== "idle") return;
    busyRef.current = true;

    statusRef.current = "requesting";
    setState({ status: "requesting", error: null, elapsedSec: 0 });
    cancelledRef.current = false;

    const failToIdle = (error: string) => {
      busyRef.current = false;
      releaseStream();
      closeAudio();
      clearTimer();
      recorderRef.current = null;
      statusRef.current = "idle";
      setState({ status: "idle", error, elapsedSec: 0 });
    };

    try {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        throw Object.assign(new Error("unsupported"), {
          name: "UnsupportedError",
        });
      }

      const picked = pickMimeCandidate();
      if (!picked) {
        failToIdle(
          "This browser does not support audio recording (MediaRecorder). Please upload an audio file instead.",
        );
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, { mimeType: picked.mime });
      } catch {
        failToIdle(
          "The recorder could not be started in this browser. Please try uploading an audio file instead.",
        );
        return;
      }
      recorderRef.current = recorder;
      chunksRef.current = [];
      accumulatedMsRef.current = 0;
      startedAtRef.current = 0;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };

      recorder.onerror = () => {
        failToIdle("Recording failed unexpectedly. Please try again.");
      };

      recorder.onstop = () => {
        const elapsedMs = accumulatedMsRef.current;
        const blobType = recorder.mimeType || picked.mime;
        const blob = new Blob(chunksRef.current, { type: blobType });
        chunksRef.current = [];
        releaseStream();
        clearTimer();
        closeAudio();
        recorderRef.current = null;
        startedAtRef.current = 0;
        accumulatedMsRef.current = 0;
        busyRef.current = false;
        statusRef.current = "idle";

        if (cancelledRef.current) {
          setState({ status: "idle", error: null, elapsedSec: 0 });
          return;
        }
        if (!blob.size) {
          setState({
            status: "idle",
            error:
              "The recording came out empty. Please check your microphone and try again.",
            elapsedSec: 0,
          });
          return;
        }

        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        const file = new File([blob], `bolinote-recording-${stamp}.${picked.ext}`, {
          type: blobType,
        });
        onCompleteRef.current(file, Math.round(elapsedMs / 1000));
        setState({ status: "idle", error: null, elapsedSec: 0 });
      };

      // Optional real-time visualization via Web Audio API.
      try {
        const Ctor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (Ctor) {
          const ctx = new Ctor();
          audioCtxRef.current = ctx;
          // Some browsers start the context suspended even inside a user
          // gesture; resume so the waveform is live.
          void ctx.resume().catch(() => undefined);
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 2048;
          source.connect(analyser);
          analyserRef.current = analyser;
        }
      } catch {
        /* visualization is best-effort only */
      }

      recorder.start(1000);
      startedAtRef.current = Date.now();
      startTimer();
      busyRef.current = false; // recording is live; statusRef guards further starts
      statusRef.current = "recording";
      setState({ status: "recording", error: null, elapsedSec: 0 });
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      let message = "Could not start recording. Please try again.";
      if (name === "NotAllowedError" || name === "SecurityError") {
        message =
          "Microphone permission was denied. Allow microphone access for this site (and check the browser/iframe permissions), then try again.";
      } else if (name === "NotFoundError" || name === "OverconstrainedError") {
        message = "No microphone was found on this device.";
      } else if (name === "NotReadableError") {
        message =
          "The microphone is already in use by another application. Close it and try again.";
      } else if (name === "UnsupportedError") {
        message =
          "This browser does not support microphone recording. Please upload an audio file instead.";
      }
      failToIdle(message);
    }
  }, [clearTimer, closeAudio, releaseStream, startTimer]);

  const pause = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "recording") return;
    recorder.pause();
    if (startedAtRef.current) {
      accumulatedMsRef.current += Date.now() - startedAtRef.current;
      startedAtRef.current = 0;
    }
    clearTimer();
    setStatus("paused");
  }, [clearTimer, setStatus]);

  const resume = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "paused") return;
    recorder.resume();
    startedAtRef.current = Date.now();
    startTimer();
    setStatus("recording");
  }, [startTimer, setStatus]);

  const stop = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    if (recorder.state === "recording" && startedAtRef.current) {
      accumulatedMsRef.current += Date.now() - startedAtRef.current;
      startedAtRef.current = 0;
    }
    clearTimer();
    try {
      recorder.stop();
    } catch {
      /* onstop still fires */
    }
  }, [clearTimer]);

  const dismissError = useCallback(() => {
    setState((prev) => (prev.error ? { ...prev, error: null } : prev));
  }, []);

  // Release everything on unmount; cancel any pending completion callback.
  // In development, React Strict Mode intentionally runs effect setup → cleanup
  // → setup on mount while preserving refs. Reset these guards in setup so the
  // simulated cleanup does not leave the recorder permanently marked busy.
  useEffect(() => {
    cancelledRef.current = false;
    busyRef.current = false;
    return () => {
      cancelledRef.current = true;
      busyRef.current = true; // no new recording after unmount
      clearTimer();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          /* ignore */
        }
      }
      releaseStream();
      closeAudio();
    };
  }, [clearTimer, closeAudio, releaseStream]);

  return { state, analyserRef, start, pause, resume, stop, dismissError };
}