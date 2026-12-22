const pairForm = document.getElementById("pair-form");
const serverInput = document.getElementById("server-url");
const codeInput = document.getElementById("pair-code");
const pairButton = document.getElementById("pair-button");
const unpairButton = document.getElementById("unpair-button");
const pairStatus = document.getElementById("pair-status");
const audioStatus = document.getElementById("audio-status");
const agentStatus = document.getElementById("agent-status");
const recordingFolder = document.getElementById("recording-folder");
const statusDot = document.getElementById("status-dot");
const enableAudioButton = document.getElementById("enable-audio");
const disableAudioButton = document.getElementById("disable-audio");
const includeMicCheckbox = document.getElementById("include-mic");

let audioContext = null;
let systemStream = null;
let microphoneStream = null;
let mixedStream = null;
let activeRecorder = null;
let activeSegment = null;
let writeQueue = Promise.resolve();
let writeError = null;
let isRecording = false;

function setNotice(element, message, tone = "") {
  element.textContent = message;
  element.className = `notice${tone ? ` ${tone}` : ""}`;
}

function showAgentState(state) {
  if (!state || typeof state !== "object") return;
  if (typeof state.message === "string") agentStatus.textContent = state.message;
  statusDot.className = `dot${state.recording ? " recording" : state.paired ? " online" : ""}`;
  if (state.serverUrl) serverInput.value = state.serverUrl;
  if (state.recordingsPath) recordingFolder.textContent = `Recording folder: ${state.recordingsPath}`;
  if (state.paired) pairStatus.textContent = `Paired to ${state.serverUrl}. This PC checks for BoliNote jobs while the companion is running.`;
  if (typeof state.audioCaptureReady === "boolean") updateAudioState(state.audioCaptureReady, state.includeMicrophone === true);
}

function updateAudioState(ready, includeMic) {
  enableAudioButton.disabled = ready || isRecording;
  disableAudioButton.disabled = !ready || isRecording;
  if (ready) {
    setNotice(audioStatus, includeMic
      ? "System playback and microphone capture are enabled. Files are created only during a meeting."
      : "System playback capture is enabled. Microphone audio will not be included.", "good");
  } else {
    setNotice(audioStatus, "Audio capture is not enabled.");
  }
}

pairForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  pairButton.disabled = true;
  setNotice(pairStatus, "Pairing securely…");
  try {
    const result = await window.boli.pair(serverInput.value.trim(), codeInput.value.trim());
    if (!result.ok) throw new Error(result.message || "Pairing failed.");
    codeInput.value = "";
    setNotice(pairStatus, "This Windows PC is paired. The one-time code has been consumed.", "good");
    showAgentState(result.state);
  } catch (error) {
    setNotice(pairStatus, error instanceof Error ? error.message : "Pairing failed.", "bad");
  } finally {
    pairButton.disabled = false;
  }
});

unpairButton.addEventListener("click", async () => {
  const result = await window.boli.unpair();
  setNotice(pairStatus, result.ok ? "Device token removed from this PC. You can revoke it in the BoliNote website too." : result.message, result.ok ? "good" : "bad");
  showAgentState(result.state);
});

enableAudioButton.addEventListener("click", async () => {
  enableAudioButton.disabled = true;
  setNotice(audioStatus, "Requesting Windows playback and microphone access…");
  try {
    // The main process grants this user-initiated display-capture request the
    // current Windows screen plus WASAPI loopback audio. Video is never recorded.
    systemStream = await navigator.mediaDevices.getDisplayMedia({
      audio: true,
      video: { width: 16, height: 16, frameRate: 1 },
    });
    const systemAudioTrack = systemStream.getAudioTracks()[0];
    if (!systemAudioTrack || systemAudioTrack.readyState !== "live") {
      throw new Error("Windows did not provide system playback audio. Check that a playback device is active.");
    }

    let includeMic = false;
    if (includeMicCheckbox.checked) {
      try {
        microphoneStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          video: false,
        });
        includeMic = microphoneStream.getAudioTracks().length > 0;
      } catch {
        microphoneStream = null;
        setNotice(audioStatus, "System audio is available; Windows did not grant microphone access. Continue without your microphone or check Windows privacy settings.", "bad");
      }
    }

    audioContext = new AudioContext();
    await audioContext.resume();
    const destination = audioContext.createMediaStreamDestination();
    audioContext.createMediaStreamSource(new MediaStream([systemAudioTrack])).connect(destination);
    if (microphoneStream) {
      audioContext.createMediaStreamSource(microphoneStream).connect(destination);
    }
    mixedStream = destination.stream;
    await window.boli.setAudioCaptureReady(true, includeMic);
    updateAudioState(true, includeMic);
    if (includeMic) {
      setNotice(audioStatus, "System playback and microphone capture are enabled. Files are created only during a meeting.", "good");
    } else if (includeMicCheckbox.checked) {
      setNotice(audioStatus, "System playback capture is enabled; microphone access was not granted.", "bad");
    } else {
      setNotice(audioStatus, "System playback capture is enabled. Microphone audio will not be included.", "good");
    }
  } catch (error) {
    systemStream?.getTracks().forEach((track) => track.stop());
    systemStream = null;
    await window.boli.setAudioCaptureReady(false, false);
    updateAudioState(false, false);
    setNotice(audioStatus, error instanceof Error ? error.message : "Could not enable Windows audio capture.", "bad");
  }
});

disableAudioButton.addEventListener("click", async () => {
  if (isRecording) return;
  await stopAudioCapture();
  await window.boli.setAudioCaptureReady(false, false);
  updateAudioState(false, false);
});

async function stopAudioCapture() {
  for (const stream of [systemStream, microphoneStream, mixedStream]) {
    stream?.getTracks().forEach((track) => track.stop());
  }
  systemStream = null;
  microphoneStream = null;
  mixedStream = null;
  if (audioContext && audioContext.state !== "closed") await audioContext.close().catch(() => undefined);
  audioContext = null;
}

function chooseRecorderMimeType() {
  const choices = ["audio/webm;codecs=opus", "audio/webm"];
  return choices.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

async function startSegment(command) {
  if (!mixedStream) throw new Error("Enable audio capture in the companion window first.");
  if (activeRecorder) throw new Error("A recording segment is already active.");
  const mimeType = chooseRecorderMimeType();
  if (!mimeType) throw new Error("This Windows companion does not support WebM/Opus audio recording.");
  await window.boli.openAudioSegment(command.jobId, command.segmentIndex);
  activeSegment = { jobId: command.jobId, segmentIndex: command.segmentIndex };
  writeQueue = Promise.resolve();
  writeError = null;
  const recorder = new MediaRecorder(mixedStream, { mimeType, audioBitsPerSecond: 96_000 });
  activeRecorder = recorder;
  isRecording = true;
  updateAudioState(true, Boolean(microphoneStream));
  recorder.addEventListener("dataavailable", (event) => {
    if (!event.data || event.data.size === 0 || !activeSegment) return;
    const { jobId, segmentIndex } = activeSegment;
    writeQueue = writeQueue.then(async () => {
      const bytes = new Uint8Array(await event.data.arrayBuffer());
      await window.boli.writeAudioChunk(jobId, segmentIndex, bytes);
    }).catch((error) => {
      writeError = error instanceof Error ? error.message : "Could not write the recording chunk.";
    });
  });
  recorder.addEventListener("error", (event) => {
    writeError = event.error?.message || "The browser audio recorder failed.";
  });
  recorder.start(1000);
}

async function stopSegment() {
  if (!activeRecorder || !activeSegment) return null;
  const recorder = activeRecorder;
  const segment = activeSegment;
  if (recorder.state !== "inactive") {
    await new Promise((resolve) => {
      recorder.addEventListener("stop", resolve, { once: true });
      recorder.stop();
    });
  }
  await writeQueue;
  const metadata = await window.boli.closeAudioSegment(segment.jobId, segment.segmentIndex);
  activeRecorder = null;
  activeSegment = null;
  isRecording = false;
  updateAudioState(true, Boolean(microphoneStream));
  if (writeError) throw new Error(writeError);
  return metadata;
}

window.boli.onRecorderCommand(async (command) => {
  try {
    if (command.type === "start") {
      await startSegment(command);
      window.boli.respondToRecorderCommand({ requestId: command.requestId, ok: true });
      return;
    }
    const metadata = await stopSegment();
    window.boli.respondToRecorderCommand({ requestId: command.requestId, ok: true, metadata });
  } catch (error) {
    window.boli.respondToRecorderCommand({
      requestId: command.requestId,
      ok: false,
      message: error instanceof Error ? error.message : "Audio capture failed.",
    });
  }
});

window.boli.onStatus(showAgentState);
window.boli.getState().then(showAgentState).catch(() => setNotice(pairStatus, "Could not read companion state.", "bad"));
