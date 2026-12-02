import { correctness, strict } from "@effect/tsgo/oxlint-presets";
import uinaf, { env, ignorePatterns, options } from "@uinaf/oxlint-config/effect/vite-plus";
import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    extends: [uinaf, correctness, strict],
    env,
    ignorePatterns,
    options: {
      ...options,
      typeCheck: true,
    },
    overrides: [
      {
        files: ["live-test/**"],
        rules: {
          "anti-slop-effect/prefer-effect-match": "off",
          "anti-slop/no-runtime-typeof": "off",
          "anti-slop/no-unknown-parameters": "off",
          "no-console": "off",
          "quality/no-conditional-empty-object-spread": "off",
          "quality/no-known-value-widening": "off",
          "quality/no-unknown-returns": "off",
          "quality/no-unsafe-dictionary-type": "off",
          "typescript/no-unsafe-assignment": "off",
        },
      },
      {
        files: ["src/remote.ts"],
        rules: {
          "@nkzw/no-instanceof": "off",
        },
      },
    ],
  },
  test: {
    coverage: {
      thresholds: {
        branches: 59,
        functions: 68,
        lines: 71,
        statements: 71,
      },
    },
    exclude: ["dist/**", "node_modules/**", ".repos/**"],
    include: ["test/**/*.test.ts"],
  },
});
