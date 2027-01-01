import { correctness, strict } from "@effect/tsgo/oxlint-presets";
import uinaf, { env, ignorePatterns } from "@uinaf/oxlint-config/effect/vite-plus";
import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    extends: [uinaf, correctness, strict],
    env,
    ignorePatterns,
    overrides: [
      {
        files: ["live-test/**"],
        rules: {
          "no-console": "off",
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
  pack: {
    entry: ["src/taizn.ts"],
  },
  staged: {
    "*": "effect-tsgo vp check --fix",
  },
  test: {
    coverage: {
      exclude: ["test/support/**"],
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
