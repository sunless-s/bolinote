if (process.platform !== "win32") {
  console.error("BoliNote Companion dev and Windows installer builds must run on Windows so Chromium and Electron match the target platform.");
  process.exit(1);
}
