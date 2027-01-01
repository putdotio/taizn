import { Context, Effect, Fiber, Match, Option, Predicate, Redacted, Ref, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { CommandFailed, CommandTimeout } from "./errors.js";
import { baseChildEnv, getPaths, withTizenPath } from "./runtime.js";
import type { ChildEnv } from "./runtime.js";

export const CommandTimeoutMs = Context.Reference<number>("taizn/CommandTimeoutMs", {
  defaultValue: () => 30_000,
});

export type RunOptions = {
  readonly finite?: boolean;
  readonly quiet?: boolean;
  readonly cwd?: string;
  readonly env?: ChildEnv;
};

export type CommandArg = string | Redacted.Redacted<string>;

export const redactCommandArgs = (args: ReadonlyArray<CommandArg>) => {
  const sensitiveValueFlags = new Set(["-p", "-dp"]);

  return args.map((arg, index) => {
    const previous = args[index - 1];

    if (
      Redacted.isRedacted(arg) ||
      (index > 0 && Predicate.isString(previous) && sensitiveValueFlags.has(previous))
    ) {
      return "[redacted]";
    }

    return arg;
  });
};

const commandFailed = (
  command: string,
  args: ReadonlyArray<CommandArg>,
  failure: {
    readonly cause?: unknown;
    readonly exitCode?: number;
    readonly signal?: string;
    readonly stderr?: string;
  } = {},
) =>
  new CommandFailed({
    args: redactCommandArgs(args),
    cause: failure.cause,
    command,
    exitCode: failure.exitCode,
    signal: failure.signal,
    stderr: failure.stderr || undefined,
  });

const commandTimeout = (command: string, args: ReadonlyArray<CommandArg>, timeoutMs: number) =>
  new CommandTimeout({ args: redactCommandArgs(args), command, timeoutMs });

const childEnv = Effect.fnUntraced(function* (env: ChildEnv | undefined) {
  return yield* withTizenPath(env ?? (yield* baseChildEnv()));
});

export const run = Effect.fn("run")(function* (
  command: string,
  args: ReadonlyArray<CommandArg>,
  options: RunOptions,
) {
  const paths = yield* getPaths();
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = yield* childEnv(options.env);
  const fail = (cause: unknown) => commandFailed(command, args, { cause });

  const child = ChildProcess.make(command, args, {
    cwd: options.cwd ?? paths.appDir,
    forceKillAfter: options.finite ? "1 second" : undefined,
    env,
    // SAFETY: quiet runs keep the child's output off the terminal so structured output stays parseable; stderr is kept for the failure's cause.
    stderr: options.quiet ? "pipe" : "inherit",
    stdin: "inherit",
    stdout: options.quiet ? "ignore" : "inherit",
  });

  const execution = options.quiet
    ? Effect.scoped(
        Effect.gen(function* () {
          const process = yield* child;

          const [stderr, exitCode] = yield* Effect.all(
            [process.stderr.pipe(Stream.decodeText, Stream.mkString), process.exitCode],
            { concurrency: 2 },
          );

          return { exitCode, stderr: stderr.trim() };
        }),
      ).pipe(Effect.mapError(fail))
    : spawner.exitCode(child).pipe(
        Effect.map((exitCode) => ({ exitCode, stderr: "" })),
        Effect.mapError(fail),
      );

  const timeoutMs = yield* CommandTimeoutMs;

  const outcome = yield* options.finite
    ? execution.pipe(
        Effect.timeoutOrElse({
          duration: timeoutMs,
          orElse: () => Effect.fail(commandTimeout(command, args, timeoutMs)),
        }),
      )
    : execution;

  if (outcome.exitCode !== 0) {
    return yield* commandFailed(command, args, {
      exitCode: outcome.exitCode,
      stderr: outcome.stderr,
    });
  }
});

export const capture = Effect.fn("capture")(function* (
  command: string,
  args: ReadonlyArray<CommandArg>,
) {
  const timeoutMs = yield* CommandTimeoutMs;
  const paths = yield* getPaths();
  const env = yield* childEnv(undefined);
  const fail = (cause: unknown) => commandFailed(command, args, { cause });

  const result = yield* Effect.scoped(
    Effect.gen(function* () {
      const process = yield* ChildProcess.make(command, args, {
        cwd: paths.appDir,
        env,
        forceKillAfter: "1 second",
        stderr: "pipe",
      });

      const [output, stderr, exitCode] = yield* Effect.all(
        [
          process.stdout.pipe(Stream.decodeText, Stream.mkString),
          process.stderr.pipe(Stream.decodeText, Stream.mkString),
          process.exitCode,
        ],
        { concurrency: 3 },
      );

      return { exitCode, output, stderr: stderr.trim() };
    }),
  ).pipe(
    Effect.mapError(fail),
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () => Effect.fail(commandTimeout(command, args, timeoutMs)),
    }),
  );

  if (result.exitCode !== 0) {
    return yield* commandFailed(command, args, {
      exitCode: result.exitCode,
      stderr: result.stderr,
    });
  }

  return result.output;
});

const drainTimeoutMs = 2000;

export const captureForDuration = Effect.fn("captureForDuration")(function* (
  command: string,
  args: ReadonlyArray<CommandArg>,
  durationMs: number,
) {
  const paths = yield* getPaths();
  const env = yield* childEnv(undefined);
  const fail = (cause: unknown) => commandFailed(command, args, { cause });

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const stdout = yield* Ref.make("");

      const process = yield* ChildProcess.make(command, args, {
        cwd: paths.appDir,
        env,
        forceKillAfter: "1 second",
        stderr: "pipe",
        stdin: "ignore",
      });

      const stdoutFiber = yield* process.stdout.pipe(
        Stream.decodeText,
        Stream.runForEach((chunk) => Ref.update(stdout, (current) => current + chunk)),
        Effect.forkScoped,
      );

      const stderrFiber = yield* process.stderr.pipe(
        Stream.decodeText,
        Stream.mkString,
        Effect.forkScoped,
      );

      const status = yield* process.exitStatus.pipe(Effect.timeoutOption(durationMs));

      if (Option.isNone(status)) {
        yield* process.kill({ forceKillAfter: "1 second" }).pipe(Effect.ignore);
        yield* Fiber.join(stdoutFiber).pipe(Effect.timeoutOption(drainTimeoutMs), Effect.ignore);

        return yield* Ref.get(stdout);
      }

      yield* Fiber.join(stdoutFiber).pipe(Effect.timeoutOption(drainTimeoutMs));

      const stopped = Match.value(status.value).pipe(
        Match.tagsExhaustive({
          Exited: ({ code }) => code === 0,
          Signaled: ({ signal }) => signal === "SIGTERM",
        }),
      );

      if (stopped) {
        return yield* Ref.get(stdout);
      }

      const stderr = yield* Fiber.join(stderrFiber).pipe(
        Effect.timeoutOption(drainTimeoutMs),
        Effect.map(Option.getOrElse(() => "")),
      );

      return yield* commandFailed(command, args, {
        ...Match.value(status.value).pipe(
          Match.tagsExhaustive({
            Exited: ({ code }) => ({ exitCode: code }),
            Signaled: ({ signal }) => ({ signal }),
          }),
        ),
        stderr: stderr.trim(),
      });
    }),
  ).pipe(Effect.catchTag("PlatformError", (cause) => Effect.fail(fail(cause))));
});
