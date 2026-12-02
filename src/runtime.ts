import { homedir } from "node:os";
import { Context, Effect, FileSystem, Layer, Option, Redacted } from "effect";
import type { Path, Terminal } from "effect";
import { Prompt } from "effect/cli";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  FileSystemFailure,
  MissingFile,
  MissingPassword,
  SecretReadInterrupted,
} from "./errors.js";

export type TaiznPaths = {
  readonly appDir: string;
  readonly configPath: string;
  readonly envPath: string;
  readonly outputDir: string;
  readonly remoteStatePath: string;
  readonly sellerDevToolsPortPath: string;
  readonly sellerProfileDir: string;
  readonly sellerStatePath: string;
  readonly stageDir: string;
  readonly taiznDir: string;
};

export type ChildEnv = Record<string, string | undefined>;

export class TaiznSystem extends Context.Service<
  TaiznSystem,
  {
    readonly canRunX86_64: Effect.Effect<boolean>;
    readonly cwd: Effect.Effect<string>;
    readonly env: Effect.Effect<NodeJS.ProcessEnv>;
    readonly homeDir: Effect.Effect<string>;
    readonly loadEnvFile: (path: string) => Effect.Effect<void>;
    readonly platform: Effect.Effect<NodeJS.Platform>;
    readonly readSecret: (
      prompt: string,
    ) => Effect.Effect<Option.Option<Redacted.Redacted>, SecretReadInterrupted>;
  }
>()("taizn/TaiznSystem") {
  static readonly Live = Layer.effect(TaiznSystem)(
    Effect.gen(function* () {
      const promptContext = yield* Effect.context<
        FileSystem.FileSystem | Path.Path | Terminal.Terminal
      >();

      return TaiznSystem.of({
        canRunX86_64: Effect.sync(() => {
          if (process.platform === "darwin") {
            return (
              process.arch !== "arm64" ||
              existsSync("/Library/Apple/usr/libexec/oah/libRosettaRuntime")
            );
          }

          return process.platform !== "linux" || process.arch === "x64";
        }),
        cwd: Effect.sync(() => process.cwd()),
        env: Effect.sync(() => process.env),
        homeDir: Effect.sync(() => homedir()),
        loadEnvFile: (path) =>
          Effect.sync(() => {
            if (existsSync(path)) {
              process.loadEnvFile(path);
            }
          }),
        platform: Effect.sync(() => process.platform),
        readSecret: (prompt) =>
          process.stdin.isTTY
            ? Prompt.run(Prompt.Hidden({ message: prompt })).pipe(
                Effect.map(Option.some),
                Effect.mapError((cause) => new SecretReadInterrupted({ cause })),
                Effect.provideContext(promptContext),
              )
            : Effect.succeedNone,
      });
    }),
  );
}

export const makePaths = (appDir: string): TaiznPaths => {
  const taiznDir = join(appDir, ".taizn");
  const sellerProfileDir = join(taiznDir, "seller", "chrome-profile");

  return {
    appDir,
    configPath: join(appDir, "taizn.json"),
    envPath: join(taiznDir, ".env"),
    outputDir: join(taiznDir, "build", "output"),
    remoteStatePath: join(taiznDir, "remote.json"),
    sellerDevToolsPortPath: join(sellerProfileDir, "DevToolsActivePort"),
    sellerProfileDir,
    sellerStatePath: join(taiznDir, "seller.json"),
    stageDir: join(taiznDir, "build", "stage"),
    taiznDir,
  };
};

export const getPaths = Effect.fn("getPaths")(function* () {
  const system = yield* TaiznSystem;
  const appDir = yield* system.cwd;

  return makePaths(appDir);
});

export const appPath = (appDir: string, path: string) =>
  isAbsolute(path) ? path : join(appDir, path);

export const loadLocalEnv = Effect.fn("loadLocalEnv")(function* () {
  const paths = yield* getPaths();
  const system = yield* TaiznSystem;
  yield* system.loadEnvFile(paths.envPath);
});

export const requireFile = Effect.fn("requireFile")(function* (path: string, label: string) {
  const fs = yield* FileSystem.FileSystem;

  const exists = yield* fs
    .exists(path)
    .pipe(Effect.mapError((cause) => new FileSystemFailure({ cause, operation: "exists", path })));

  if (!exists) {
    return yield* new MissingFile({ label, path });
  }

  return path;
});

export const baseChildEnv = Effect.fn("baseChildEnv")(function* () {
  const system = yield* TaiznSystem;
  const source = yield* system.env;
  const env: ChildEnv = { ...source };

  for (const key of Object.keys(env)) {
    if (key.startsWith("TAIZN_")) {
      delete env[key];
    }
  }

  delete env.DYLD_INSERT_LIBRARIES;

  return env;
});

export const appBuildEnv = Effect.fn("appBuildEnv")(function* () {
  const env = yield* baseChildEnv();

  for (const key of Object.keys(env)) {
    if (key.startsWith("TIZEN_")) {
      delete env[key];
    }
  }

  delete env.SDB;

  return env;
});

export const withTizenPath = Effect.fn("withTizenPath")(function* (env: ChildEnv) {
  const system = yield* TaiznSystem;
  const home = yield* system.homeDir;

  return {
    ...env,
    PATH: `${join(home, "tizen-studio/tools/ide/bin")}:${join(home, "tizen-studio/tools")}:${
      env.PATH ?? ""
    }`,
  };
});

export const defaultTizenCli = Effect.fn("defaultTizenCli")(function* () {
  const system = yield* TaiznSystem;
  const home = yield* system.homeDir;

  return join(home, "tizen-studio/tools/ide/bin/tizen");
});

export const defaultSdb = Effect.fn("defaultSdb")(function* () {
  const system = yield* TaiznSystem;
  const home = yield* system.homeDir;

  return join(home, "tizen-studio/tools/sdb");
});

const machOX86_64 = 0x01_00_00_07;
const machOArm64 = 0x01_00_00_0c;

const fatArchCpuTypes = (bytes: Uint8Array, view: DataView) => {
  const count = view.getUint32(4);
  const stride = view.getUint32(0) === 0xca_fe_ba_bf ? 32 : 20;
  const cpuTypes: Array<number> = [];

  for (let index = 0; index < count && 8 + (index + 1) * stride <= bytes.length; index++) {
    cpuTypes.push(view.getUint32(8 + index * stride));
  }

  return cpuTypes;
};

export const needsRosetta = (bytes: Uint8Array) => {
  if (bytes.length < 8) {
    return false;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bigEndianMagic = view.getUint32(0);

  if (bigEndianMagic === 0xca_fe_ba_be || bigEndianMagic === 0xca_fe_ba_bf) {
    const cpuTypes = fatArchCpuTypes(bytes, view);

    return cpuTypes.includes(machOX86_64) && !cpuTypes.includes(machOArm64);
  }

  return view.getUint32(0, true) === 0xfe_ed_fa_cf && view.getUint32(4, true) === machOX86_64;
};

export const readPassword = Effect.fn("readPassword")(function* (
  value: Redacted.Redacted | undefined,
  prompt: string,
  missing: { readonly action: string; readonly variable: string },
) {
  if (value && Redacted.value(value)) {
    return value;
  }

  const system = yield* TaiznSystem;
  const entered = yield* system.readSecret(prompt);

  if (Option.isNone(entered) || !Redacted.value(entered.value)) {
    return yield* new MissingPassword(missing);
  }

  return entered.value;
});

export const redactCommandArgs = (args: ReadonlyArray<string>) => {
  const sensitiveValueFlags = new Set(["-p", "-dp"]);

  return args.map((arg, index) => {
    if (index > 0 && sensitiveValueFlags.has(args[index - 1] ?? "")) {
      return "[redacted]";
    }

    return arg;
  });
};
