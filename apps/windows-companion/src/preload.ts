import { contextBridge, ipcRenderer } from "electron";

export interface RecorderCommand {
  requestId: string;
  type: "start" | "stop";
  jobId: string;
  segmentIndex?: number;
}

contextBridge.exposeInMainWorld("boli", {
  getState: () => ipcRenderer.invoke("state:get"),
  pair: (serverUrl: string, code: string) => ipcRenderer.invoke("companion:pair", { serverUrl, code }),
  unpair: () => ipcRenderer.invoke("companion:unpair"),
  setAudioCaptureReady: (ready: boolean, includeMicrophone: boolean) =>
    ipcRenderer.invoke("capture:ready", { ready, includeMicrophone }),
  openAudioSegment: (jobId: string, segmentIndex: number) =>
    ipcRenderer.invoke("recording:open", { jobId, segmentIndex }),
  writeAudioChunk: (jobId: string, segmentIndex: number, data: Uint8Array) =>
    ipcRenderer.invoke("recording:chunk", { jobId, segmentIndex, data }),
  closeAudioSegment: (jobId: string, segmentIndex: number) =>
    ipcRenderer.invoke("recording:close", { jobId, segmentIndex }),
  respondToRecorderCommand: (result: Record<string, unknown>) =>
    ipcRenderer.send("recorder:response", result),
  onRecorderCommand: (callback: (command: RecorderCommand) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, command: RecorderCommand) => callback(command);
    ipcRenderer.on("recorder:command", listener);
    return () => ipcRenderer.removeListener("recorder:command", listener);
  },
  onStatus: (callback: (status: Record<string, unknown>) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: Record<string, unknown>) => callback(status);
    ipcRenderer.on("agent:status", listener);
    return () => ipcRenderer.removeListener("agent:status", listener);
  },
});
