import { Effect, FileSystem, Schema } from "effect";
import type { TaiznEnv } from "./env.js";
import { FileSystemFailure, InvalidJson } from "./errors.js";
import { emitResult, readJsonFile } from "./io.js";
import { getPaths } from "./runtime.js";
import { listTizenTargets } from "./tizen.js";

class TargetAlias extends Schema.Class<TargetAlias, { readonly brand: unique symbol }>(
  "TargetAlias",
)({
  alias: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
  tvHost: Schema.optional(Schema.NonEmptyString),
}) {}

class TargetsFile extends Schema.Class<TargetsFile, { readonly brand: unique symbol }>(
  "TargetsFile",
)({
  targets: Schema.Array(TargetAlias),
}) {}

type TargetsOptions = {
  readonly artifact?: string;
  readonly fields?: string;
  readonly json?: boolean;
};

export const listTargets = Effect.fn("listTargets")(function* (
  env: TaiznEnv,
  options: TargetsOptions = {},
) {
  const paths = yield* getPaths();
  const aliases = yield* readTargetsFile();
  const connected = yield* listTizenTargets(env);

  const result = {
    aliases,
    configured: {
      target: env.target,
      tvHost: env.tvHost,
    },
    connected,
    paths: {
      targets: `${paths.taiznDir}/targets.json`,
    },
  };

  yield* emitResult(result, options, {
    lines: () => [
      "Tizen targets:",
      ...(connected.length === 0 ? ["- connected: none"] : []),
      ...connected.map(
        (target) => `- connected: ${target.id}${target.label ? ` (${target.label})` : ""}`,
      ),
      ...(aliases.length === 0
        ? ["- aliases: none"]
        : aliases.map((alias) => `- ${alias.alias}: ${alias.target}`)),
    ],
  });
});

export const showCurrentTarget = Effect.fn("showCurrentTarget")(function* (
  env: TaiznEnv,
  options: TargetsOptions = {},
) {
  const aliases = yield* readTargetsFile();
  const alias = aliases.find((candidate) => candidate.target === env.target);

  const result = {
    alias: alias?.alias,
    target: env.target,
    tvHost: env.tvHost ?? alias?.tvHost,
  };

  yield* emitResult(result, options, {
    lines: ({ alias: aliasName, target, tvHost }) => [
      `target: ${target ?? "unset"}`,
      `tv_host: ${tvHost ?? "unset"}`,
      ...(aliasName ? [`alias: ${aliasName}`] : []),
    ],
  });
});

const readTargetsFile = Effect.fn("readTargetsFile")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* getPaths();
  const path = `${paths.taiznDir}/targets.json`;

  const exists = yield* fs
    .exists(path)
    .pipe(Effect.mapError((cause) => new FileSystemFailure({ cause, operation: "exists", path })));

  if (!exists) {
    return [];
  }

  const json = yield* readJsonFile(path);

  const decoded = yield* Schema.decodeUnknownEffect(TargetsFile)(json, { errors: "all" }).pipe(
    Effect.mapError((error) => new InvalidJson({ details: error.message, file: path })),
  );

  return decoded.targets;
});
