import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import { captureForDuration, redactCommandArgs } from "../../src/process.js";
import { appBuildEnv, TaiznSystem } from "../../src/runtime.js";
import { tempDir } from "../support/cli.js";
import { waitForFile } from "../support/fixtures.js";

describe("taizn cli", () => {
  it.effect("keeps consumer build env free of taizn and tizen variables", () =>
    appBuildEnv().pipe(
      Effect.provideService(TaiznSystem, {
        canRunX86_64: Effect.succeed(true),
        cwd: Effect.succeed(process.cwd()),
        env: Effect.succeed({
          DYLD_INSERT_LIBRARIES: "bad-preload",
          PATH: "/bin",
          SDB: "leaky-sdb",
          TAIZN_TARGET: "1.2.3.4:26101",
          TIZEN_PROFILE: "leaky-profile",
        }),
        homeDir: Effect.succeed("/Users/tester"),
        loadEnvFile: () => Effect.void,
        platform: Effect.succeed(process.platform),
        readSecret: () => Effect.succeedNone,
      }),
      Effect.map((env) => {
        assert.strictEqual(env.PATH, "/bin");
        assert.notProperty(env, "DYLD_INSERT_LIBRARIES");
        assert.notProperty(env, "SDB");
        assert.notProperty(env, "TAIZN_TARGET");
        assert.notProperty(env, "TIZEN_PROFILE");
      }),
    ),
  );

  it("redacts Tizen password command arguments", async () => {
    assert.deepEqual(redactCommandArgs(["-p", "author", "-dp", "dist"]), [
      "-p",
      "[redacted]",
      "-dp",
      "[redacted]",
    ]);
  });

  it("force-closes interrupted log processes that ignore SIGTERM", async () => {
    const dir = tempDir("taizn-stubborn-log-");
    const command = join(dir, "stubborn-log.mjs");
    const pidPath = join(dir, "child.pid");
    writeFileSync(
      command,
      `#!/usr/bin/env node
        import { writeFileSync } from "node:fs";
        process.on("SIGTERM", () => {});
        writeFileSync(process.argv[2], String(process.pid));
        setInterval(() => {}, 1_000);
        await new Promise(() => {});
      `,
    );
    chmodSync(command, 0o755);

    const fiber = Effect.runFork(
      captureForDuration(command, [pidPath], 30_000).pipe(
        Effect.provide(TaiznSystem.Live.pipe(Layer.provideMerge(NodeServices.layer))),
      ),
    );

    const pid = Number(await waitForFile(pidPath));
    const startedAt = Date.now();

    await Effect.runPromise(Fiber.interrupt(fiber));

    assert.isAtLeast(Date.now() - startedAt, 900);
    assert.isBelow(Date.now() - startedAt, 3000);
    assert.throws(() => process.kill(pid, 0));
  });

  it("captures timed output and reports a failed capture's stderr", async () => {
    const dir = tempDir("taizn-capture-duration-");
    const command = join(dir, "log.mjs");
    writeFileSync(
      command,
      `#!/usr/bin/env node
        if (process.argv[2] === "fail") {
          console.error("dlog unavailable");
          process.exit(3);
        }
        if (process.argv[2] === "silent") {
          process.exit(4);
        }
        console.log("first line");
        setInterval(() => {}, 1_000);
      `,
    );
    chmodSync(command, 0o755);

    const layer = TaiznSystem.Live.pipe(Layer.provideMerge(NodeServices.layer));

    const output = await Effect.runPromise(
      captureForDuration(command, ["stream"], 2000).pipe(Effect.provide(layer)),
    );

    assert.strictEqual(output, "first line\n");

    const failure = await Effect.runPromise(
      captureForDuration(command, ["fail"], 5000).pipe(Effect.flip, Effect.provide(layer)),
    );

    assert.strictEqual(failure._tag, "CommandFailed");
    assert.include(failure.message, "dlog unavailable");
    assert.include(failure.message, "exit code 3");

    const silent = await Effect.runPromise(
      captureForDuration(command, ["silent"], 5000).pipe(Effect.flip, Effect.provide(layer)),
    );

    assert.include(silent.message, "exit code 4");
  });
});
