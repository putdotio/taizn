import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterAll } from "@effect/vitest";
import { Console, Effect, Layer } from "effect";
import { runTaiznCli } from "../../src/main.js";
import { CommandTimeoutMs } from "../../src/process.js";
import { TaiznSystem } from "../../src/runtime.js";
import { SellerTimeoutMs } from "../../src/seller.js";

const cliPath = resolve("dist/taizn.mjs");

const tempDirs: Array<string> = [];

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { force: true, recursive: true });
  }
});

export const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);

  return dir;
};

const withoutTaiznEnv = (source: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(source).filter(([key]) => !key.startsWith("TAIZN_")));

export const spawnTaizn = (args: Array<string>, cwd = process.cwd(), env: NodeJS.ProcessEnv = {}) =>
  spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...withoutTaiznEnv(process.env),
      ...env,
    },
  });

type TaiznHostOptions = {
  readonly canRunX86_64?: boolean;
  readonly commandTimeoutMs?: number;
  readonly platform?: NodeJS.Platform;
  readonly sellerTimeoutMs?: number;
};

export const runTaiznInProcess = async (
  args: Array<string>,
  cwd = process.cwd(),
  env: NodeJS.ProcessEnv = {},
  {
    canRunX86_64 = true,
    commandTimeoutMs = 30_000,
    platform = process.platform,
    sellerTimeoutMs = 10_000,
  }: TaiznHostOptions = {},
): Promise<{ readonly status: number; readonly stderr: string; readonly stdout: string }> => {
  const stdout: Array<string> = [];
  const stderr: Array<string> = [];

  const system = Layer.succeed(TaiznSystem)({
    canRunX86_64: Effect.succeed(canRunX86_64),
    cwd: Effect.sync(() => realpathSync(cwd)),
    env: Effect.succeed({ ...withoutTaiznEnv(process.env), ...env }),
    homeDir: Effect.sync(() => env.HOME ?? homedir()),
    loadEnvFile: () => Effect.void,
    platform: Effect.succeed(platform),
    readSecret: () => Effect.succeedNone,
  });

  const status = await Effect.runPromise(
    runTaiznCli(args).pipe(
      Effect.provideService(CommandTimeoutMs, commandTimeoutMs),
      Effect.provideService(SellerTimeoutMs, sellerTimeoutMs),
      Effect.provideService(Console.Console, makeCapturedConsole(stdout, stderr)),
      Effect.provide(Layer.mergeAll(NodeServices.layer, system)),
    ),
  );

  return {
    status,
    stderr: joinOutputLines(stderr),
    stdout: joinOutputLines(stdout),
  };
};

const joinOutputLines = (lines: ReadonlyArray<string>) => lines.map((line) => `${line}\n`).join("");

const format = (args: ReadonlyArray<unknown>) => args.map(String).join(" ");

const makeCapturedConsole = (stdout: Array<string>, stderr: Array<string>): Console.Console => {
  const realConsole = globalThis.console;

  return {
    assert: realConsole.assert.bind(realConsole),
    clear: realConsole.clear.bind(realConsole),
    count: realConsole.count.bind(realConsole),
    countReset: realConsole.countReset.bind(realConsole),
    debug: (...args: ReadonlyArray<unknown>) => stdout.push(format(args)),
    dir: realConsole.dir.bind(realConsole),
    dirxml: realConsole.dirxml.bind(realConsole),
    error: (...args: ReadonlyArray<unknown>) => stderr.push(format(args)),
    group: realConsole.group.bind(realConsole),
    groupCollapsed: realConsole.groupCollapsed.bind(realConsole),
    groupEnd: realConsole.groupEnd.bind(realConsole),
    info: (...args: ReadonlyArray<unknown>) => stdout.push(format(args)),
    log: (...args: ReadonlyArray<unknown>) => stdout.push(format(args)),
    table: realConsole.table.bind(realConsole),
    time: realConsole.time.bind(realConsole),
    timeEnd: realConsole.timeEnd.bind(realConsole),
    timeLog: realConsole.timeLog.bind(realConsole),
    trace: realConsole.trace.bind(realConsole),
    warn: (...args: ReadonlyArray<unknown>) => stderr.push(format(args)),
  };
};
