// Run the Next.js standalone production server for local/VPS installations.
// Next's standalone output does not copy .env.local, so package.json loads it
// with Node's --env-file-if-exists option before this wrapper runs.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(scriptDir, "..");
process.chdir(projectDir);
process.env.HOSTNAME = process.env.BOLINOTE_HOST?.trim() || "0.0.0.0";

await import(pathToFileURL(path.join(projectDir, ".next", "standalone", "server.js")).href);
