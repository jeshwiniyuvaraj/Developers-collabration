import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "test-results/**",
      "playwright-report/**",
      ".local/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["backend/**/*.ts", "tests/**/*.ts", "playwright.config.ts"],
    rules: { "no-console": "off" },
  },
);
