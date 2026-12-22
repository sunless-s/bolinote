/**
 * Compiles the pure-logic unit tests (tests/unit.test.ts) with the project's
 * TypeScript, then runs them in Node. No external services are contacted.
 *
 * Usage: npm test
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const tscBin = join(root, "node_modules", "typescript", "bin", "tsc");
const outDir = mkdtempSync(join(tmpdir(), "bolinote-tests-"));

try {
  const compile = spawnSync(
    process.execPath,
    [
      tscBin,
      join(root, "tests", "unit.test.ts"),
      "--outDir",
      outDir,
      "--module",
      "commonjs",
      "--target",
      "es2022",
      "--moduleResolution",
      "node",
      "--esModuleInterop",
      "--skipLibCheck",
      "--strict",
      "--lib",
      "es2022,dom",
      "--types",
      "node",
    ],
    { cwd: root, stdio: "inherit" },
  );

  if (compile.status !== 0) {
    console.error("Test compilation failed.");
    process.exit(compile.status ?? 1);
  }

  const run = spawnSync(process.execPath, [join(outDir, "tests", "unit.test.js")], {
    cwd: root,
    stdio: "inherit",
  });
  process.exit(run.status ?? 1);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}