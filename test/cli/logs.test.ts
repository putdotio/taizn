import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { runTaiznInProcess, tempDir } from "../support/cli.js";
import { createToolingFixture, itReapsHungCommand } from "../support/fixtures.js";

describe("taizn cli", () => {
  it("captures target logs as JSON", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["logs", "capture", "--json", "--app", "Example"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const logs = parseLogsJson(result.stdout);
    assert.strictEqual(logs.lineCount, 1);
    assert.include(logs.lines[0] ?? "", "Example");
  });

  it("connects configured targets before log capture", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["logs", "capture", "--json", "--app", "Example"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "192.0.2.10:26101",
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    assert.strictEqual(parseLogsJson(result.stdout).target, "192.0.2.10:26101");
  });

  it("honors explicit JSON log output mode", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(
      ["logs", "capture", "--output", "json", "--app", "Example"],
      dir,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
        TAIZN_TARGET: "127.0.0.1:26101",
      },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    assert.strictEqual(parseLogsJson(result.stdout).lineCount, 1);
  });

  it("captures target logs as text by default", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["logs", "capture", "--app", "Example"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    assert.include(result.stdout, "Captured 1 log lines from 127.0.0.1:26101");
  });

  it("formats output=json errors as structured JSON", async () => {
    const dir = tempDir("taizn-json-error-");

    const result = await runTaiznInProcess(["logs", "capture", "--output=json"], dir, {
      TAIZN_SDB: "/bin/echo",
      TAIZN_TARGET: "",
    });

    assert.strictEqual(result.status, 1);
    assert.strictEqual(result.stdout, "");
    assert.deepStrictEqual(JSON.parse(result.stderr), {
      error: {
        message: "No Tizen target is connected. Set TAIZN_TARGET or connect exactly one device.",
        type: "MissingTizenTarget",
      },
      ok: false,
    });
  });

  it("formats output ndjson errors as structured JSON", async () => {
    const dir = tempDir("taizn-ndjson-error-");

    const result = await runTaiznInProcess(["logs", "capture", "--output", "ndjson"], dir, {
      TAIZN_SDB: "/bin/echo",
      TAIZN_TARGET: "",
    });

    assert.strictEqual(result.status, 1);
    assert.strictEqual(result.stdout, "");
    assert.deepStrictEqual(JSON.parse(result.stderr), {
      error: {
        message: "No Tizen target is connected. Set TAIZN_TARGET or connect exactly one device.",
        type: "MissingTizenTarget",
      },
      ok: false,
    });
  });

  it("honors target log capture duration", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(
      ["logs", "capture", "--json", "--duration-ms", "500"],
      dir,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
        TAIZN_TARGET: "127.0.0.1:26101",
      },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const logs = parseLogsJson(result.stdout);
    assert.isAtLeast(logs.lineCount, 1);
    assert.include(logs.lines[0] ?? "", "streamed");
  });

  it("cleans up bounded log capture after a spawn error", async () => {
    const dir = createToolingFixture();
    const brokenSdb = join(dir, "non-executable-sdb");
    writeFileSync(brokenSdb, "not executable\n");
    const startedAt = Date.now();

    const result = await runTaiznInProcess(
      ["logs", "capture", "--json", "--duration-ms", "10000"],
      dir,
      {
        TAIZN_SDB: brokenSdb,
        TAIZN_TARGET: "127.0.0.1:26101",
      },
    );

    assert.strictEqual(result.status, 1);
    assert.include(result.stderr, "Command failed");
    assert.isBelow(Date.now() - startedAt, 2000);
  });

  it("streams target logs as NDJSON", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(
      ["logs", "capture", "--output", "ndjson", "--app", "Example"],
      dir,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
        TAIZN_TARGET: "127.0.0.1:26101",
      },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");

    const lines = result.stdout
      .trim()
      .split("\n")
      .map((line) => parseLogLineJson(line));

    assert.lengthOf(lines, 1);
    assert.include(lines[0].line, "Example");
  });

  it("keeps NDJSON logs quiet when auto-picking one target", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(
      ["logs", "capture", "--output", "ndjson", "--app", "Example"],
      dir,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");

    const lines = result.stdout
      .trim()
      .split("\n")
      .map((line) => parseLogLineJson(line));

    assert.lengthOf(lines, 1);
    assert.include(lines[0].line, "Example");
  });

  it("rejects invalid log output mode before resolving device tooling", async () => {
    const dir = tempDir("taizn-invalid-log-output-");
    const result = await runTaiznInProcess(["logs", "capture", "--output", "yaml"], dir);

    assert.strictEqual(result.status, 1);
    assert.include(result.stderr, "Invalid logs output");
    assert.notInclude(result.stderr, "sdb not found");
  });

  itReapsHungCommand({ args: ["logs", "capture", "--json"], stage: "dlog", tool: "sdb" });

  itReapsHungCommand({
    args: ["logs", "capture", "--duration-ms", "100"],
    stage: "connect",
    tool: "sdb",
  });
});

const LogsJsonSchema = Schema.Struct({
  lineCount: Schema.Finite,
  lines: Schema.Array(Schema.String),
  target: Schema.String,
});

type LogsJson = typeof LogsJsonSchema.Type;

const parseLogLineJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      app: Schema.optional(Schema.String),
      index: Schema.Finite,
      line: Schema.String,
      target: Schema.String,
    }),
  ),
);

const parseLogsJson = (text: string): LogsJson => {
  const logs: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(LogsJsonSchema)(logs);
};
