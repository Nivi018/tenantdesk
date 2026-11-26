import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default [
  { ignores: ["**/dist/**", "**/node_modules/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ["client/src/**/*.{ts,tsx}"], languageOptions: { globals: globals.browser } },
  { files: ["server/**/*.{ts,mjs}", "scripts/**/*.mjs"], languageOptions: { globals: globals.node } },
];
