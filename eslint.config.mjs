import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "out/**",
      "build/**",
      "next-env.d.ts",
      ".next/**",
      ".cache/**",
      ".arena/**",
      ".tmp*/**",
      "coverage/**",
      "apps/windows-companion/dist/**",
      "apps/windows-companion/release/**",
      "apps/windows-companion/browsers/**",
    ],
  },
];

export default eslintConfig;
