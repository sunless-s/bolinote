import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const packageDirectory = path.resolve(scriptDirectory, "..");
const browsersPath = path.join(packageDirectory, "browsers");
const cli = path.join(packageDirectory, "node_modules", "playwright-core", "cli.js");
const result = spawnSync(process.execPath, [cli, "install", "chromium"], {
  cwd: packageDirectory,
  stdio: "inherit",
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersPath },
});

if (result.error) throw result.error;
process.exit(result.status ?? 1);
