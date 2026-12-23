import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { needsRosetta } from "../../src/runtime.js";
import { runTaiznInProcess, spawnTaizn, tempDir } from "../support/cli.js";
import { createToolingFixture, itReapsHungCommand } from "../support/fixtures.js";

describe("taizn cli", () => {
  it("checks tooling without requiring a project config", () => {
    const dir = tempDir("taizn-check-");

    const result = spawnTaizn(["check"], dir, {
      TAIZN_SDB: "/bin/echo",
      TAIZN_TIZEN_CLI: "/bin/echo",
    });

    assert.strictEqual(result.status, 0);
    assert.include(result.stdout, "Tizen CLI: /bin/echo");
    assert.include(result.stdout, "sdb: /bin/echo");
    assert.include(result.stdout, "connected targets: none");
    assert.strictEqual(result.stderr, "");
  });

  it("checks tooling and connected targets as JSON", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["check", "--json"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const check = parseCheckJson(result.stdout);
    assert.deepStrictEqual(check, {
      configuredTarget: "127.0.0.1:26101",
      targets: [{ id: "127.0.0.1:26101", label: "ExampleTV", state: "device" }],
      tools: {
        sdb: join(dir, "fake-sdb.mjs"),
        tizenCli: join(dir, "fake-tizen.mjs"),
      },
    });
  });

  it("accepts script tools on a host without Rosetta", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(
      ["check", "--json"],
      dir,
      { TAIZN_SDB: join(dir, "fake-sdb.mjs"), TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs") },
      { canRunX86_64: false },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
  });

  it("tells x86_64-only Mach-O binaries apart from ones Apple Silicon runs natively", () => {
    assert.isTrue(needsRosetta(machOThin(x86_64CpuType)));
    assert.isTrue(needsRosetta(machOFat([i386CpuType, x86_64CpuType])));
    assert.isFalse(needsRosetta(machOThin(arm64CpuType)));
    assert.isFalse(needsRosetta(machOFat([x86_64CpuType, arm64CpuType])));
    assert.isTrue(needsRosetta(machOFat64([x86_64CpuType])));
    assert.isFalse(needsRosetta(machOFat64([x86_64CpuType, arm64CpuType])));
    assert.isFalse(needsRosetta(Buffer.from("#!/bin/sh\n")));
  });

  it("checks the bundled JDK only for the Tizen CLI", async () => {
    const dir = createToolingFixture();
    const bin = join(dir, "tizen-studio/tools/ide/bin");
    const javaDir = join(dir, "tizen-studio/jdk/Contents/Home/bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(javaDir, { recursive: true });
    writeFileSync(join(javaDir, "java"), machOThin(x86_64CpuType));
    const sdb = join(bin, "sdb.mjs");
    writeFileSync(sdb, readFileSync(join(dir, "fake-sdb.mjs")));
    chmodSync(sdb, 0o755);

    const result = await runTaiznInProcess(
      ["check", "--json"],
      dir,
      { TAIZN_SDB: sdb, TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs") },
      { canRunX86_64: false },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
  });

  it("reports missing Rosetta for an x86_64 sdb", async () => {
    const dir = createToolingFixture();
    const sdb = join(dir, "sdb");
    writeFileSync(sdb, machOThin(x86_64CpuType));
    chmodSync(sdb, 0o755);

    const result = await runTaiznInProcess(
      ["check", "--json"],
      dir,
      { TAIZN_SDB: sdb, TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs") },
      { canRunX86_64: false },
    );

    assert.strictEqual(result.status, 1);
    assert.strictEqual(result.stdout, "");
    assert.deepStrictEqual(JSON.parse(result.stderr), {
      error: {
        message: `sdb at ${sdb} is an x86_64 binary and this Apple Silicon Mac has no Rosetta 2. Install it with: softwareupdate --install-rosetta --agree-to-license`,
        type: "RosettaRequired",
      },
      ok: false,
    });
  });

  it("reports missing Rosetta for the Tizen CLI's bundled x86_64 JDK", async () => {
    const dir = createToolingFixture();
    const studio = join(dir, "tizen-studio");
    const bin = join(studio, "tools/ide/bin");
    const javaDir = join(studio, "jdk/Contents/Home/bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(javaDir, { recursive: true });
    writeFileSync(join(bin, "tizen"), '#!/bin/sh\nexec "$(dirname "$0")/tizen.sh" "$@"\n');
    writeFileSync(join(javaDir, "java"), machOThin(x86_64CpuType));
    const linkedTizen = join(dir, "tizen");
    symlinkSync(join(bin, "tizen"), linkedTizen);
    const sdb = join(dir, "sdb");
    writeFileSync(sdb, machOFat([x86_64CpuType, arm64CpuType]));

    const result = await runTaiznInProcess(
      ["check", "--json"],
      dir,
      { TAIZN_SDB: sdb, TAIZN_TIZEN_CLI: linkedTizen },
      { canRunX86_64: false },
    );

    assert.strictEqual(result.status, 1);
    const error = JSON.parse(result.stderr).error;
    assert.strictEqual(error.type, "RosettaRequired");
    assert.include(error.message, `Tizen CLI at ${realpathSync(join(javaDir, "java"))}`);
    assert.include(error.message, "softwareupdate --install-rosetta --agree-to-license");
  });

  it("lists connected and aliased targets as JSON", async () => {
    const dir = createToolingFixture();
    mkdirSync(join(dir, ".taizn"), { recursive: true });
    writeFileSync(
      join(dir, ".taizn/targets.json"),
      JSON.stringify({ targets: [{ alias: "living-room", target: "127.0.0.1:26101" }] }),
    );

    const result = await runTaiznInProcess(["targets", "list", "--json"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const targets = parseTargetsJson(result.stdout);
    assert.strictEqual(targets.aliases[0]?.alias, "living-room");
    assert.strictEqual(targets.connected[0]?.id, "127.0.0.1:26101");
  });

  it("reports why a Tizen tool could not start", async () => {
    const dir = tempDir("taizn-unrunnable-sdb-");
    writeFileSync(join(dir, "sdb"), "");
    chmodSync(join(dir, "sdb"), 0o644);

    const result = await runTaiznInProcess(["targets", "list", "--json"], dir, {
      TAIZN_SDB: join(dir, "sdb"),
    });

    assert.strictEqual(result.status, 1);
    const error = JSON.parse(result.stderr).error;
    assert.strictEqual(error.type, "CommandFailed");
    assert.include(error.cause, "PermissionDenied");
  });

  itReapsHungCommand({ args: ["targets", "list", "--json"], stage: "devices", tool: "sdb" });
});

const CheckJsonSchema = Schema.Struct({
  configuredTarget: Schema.optional(Schema.String),
  targets: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      state: Schema.String,
    }),
  ),
  tools: Schema.Struct({
    sdb: Schema.String,
    tizenCli: Schema.String,
  }),
});

type CheckJson = typeof CheckJsonSchema.Type;

const TargetsJsonSchema = Schema.Struct({
  aliases: Schema.Array(
    Schema.Struct({
      alias: Schema.String,
      target: Schema.String,
      tvHost: Schema.optional(Schema.String),
    }),
  ),
  connected: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      state: Schema.String,
    }),
  ),
});

type TargetsJson = typeof TargetsJsonSchema.Type;

const parseCheckJson = (text: string): CheckJson => {
  const check: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(CheckJsonSchema)(check);
};

const parseTargetsJson = (text: string): TargetsJson => {
  const targets: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(TargetsJsonSchema)(targets);
};

const x86_64CpuType = 0x01_00_00_07;

const arm64CpuType = 0x01_00_00_0c;

const i386CpuType = 0x00_00_00_07;

const machOThin = (cpuType: number) => {
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfe_ed_fa_cf, 0);
  bytes.writeUInt32LE(cpuType, 4);

  return bytes;
};

const machOFat = (cpuTypes: ReadonlyArray<number>) => {
  const bytes = Buffer.alloc(8 + cpuTypes.length * 20);
  bytes.writeUInt32BE(0xca_fe_ba_be, 0);
  bytes.writeUInt32BE(cpuTypes.length, 4);
  cpuTypes.forEach((cpuType, index) => bytes.writeUInt32BE(cpuType, 8 + index * 20));

  return bytes;
};

const machOFat64 = (cpuTypes: ReadonlyArray<number>) => {
  const bytes = Buffer.alloc(8 + cpuTypes.length * 32);
  bytes.writeUInt32BE(0xca_fe_ba_bf, 0);
  bytes.writeUInt32BE(cpuTypes.length, 4);
  cpuTypes.forEach((cpuType, index) => bytes.writeUInt32BE(cpuType, 8 + index * 32));

  return bytes;
};
