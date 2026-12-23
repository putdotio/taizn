import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { runTaiznInProcess, spawnTaizn, tempDir } from "../support/cli.js";

describe("taizn cli", () => {
  it("prints help without a project config", () => {
    const result = spawnTaizn(["--help"]);

    assert.strictEqual(result.status, 0);
    assert.include(result.stdout, "COMMANDS");
    assert.include(result.stdout, "apps");
    assert.include(result.stdout, "check");
    assert.include(result.stdout, "launch");
    assert.include(result.stdout, "package");
    assert.include(result.stdout, "prepare");
    assert.include(result.stdout, "prove");
    assert.include(result.stdout, "run");
    assert.include(result.stdout, "seller");
    assert.include(result.stdout, "tv");
    assert.strictEqual(result.stderr, "");
  });

  it("prints the package version", () => {
    const result = spawnTaizn(["--version"]);

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout.trim(), /^taizn v\d+\.\d+\.\d+/);
    assert.strictEqual(result.stderr, "");
  });

  it("describes the agent-facing command surface as JSON", async () => {
    const result = await runTaiznInProcess(["describe"]);

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const rawDescribed = JSON.parse(result.stdout);
    assert.deepStrictEqual(Object.keys(rawDescribed).sort(), ["commands", "name", "schemaVersion"]);
    const described = parseDescribeJson(result.stdout);
    assert.strictEqual(described.name, "taizn");
    assert.strictEqual(described.schemaVersion, 2);
    assert.isTrue(described.commands.some((command) => command.command === "prove"));
    assert.isTrue(described.commands.some((command) => command.command === "probe hosted-assets"));
    assert.isTrue(described.commands.some((command) => command.command === "prepare submission"));
    assert.isTrue(described.commands.some((command) => command.command === "seller apps list"));
    assert.isFalse(described.commands.some((command) => command.command === "targets"));
    assert.isFalse(described.commands.some((command) => command.command === "tv"));
    assert.isTrue(described.commands.some((command) => command.command === "targets list"));
    assert.isTrue(described.commands.some((command) => command.command === "tv press"));

    for (const command of ["launch", "profile", "package", "install", "run"]) {
      assert.isTrue(
        described.commands.some((describedCommand) => describedCommand.command === command),
      );
    }

    const tvPair = described.commands.find((command) => command.command === "tv pair");
    assert.deepStrictEqual(tvPair?.flags, ["--dry-run", "--show-token"]);
    const tvPress = described.commands.find((command) => command.command === "tv press");
    assert.include(tvPress?.flags ?? [], "--delay-ms <ms>");
    const tvScript = described.commands.find((command) => command.command === "tv script");
    assert.isFalse(tvScript?.fieldMask);
  });

  it("reports missing config without a stack trace", async () => {
    const dir = tempDir("taizn-missing-config-");
    const result = await runTaiznInProcess(["package"], dir);

    assert.strictEqual(result.status, 1);
    assert.include(result.stderr, "Config file not found:");
    assert.notInclude(result.stderr, "Error:");
  });

  it("returns structured CLI parse errors in JSON mode", () => {
    const result = spawnTaizn(["prove", "--json"]);

    assert.strictEqual(result.status, 1);
    assert.strictEqual(result.stdout, "");
    assert.deepStrictEqual(JSON.parse(result.stderr), {
      error: {
        message: "Missing required argument: query",
        type: "ShowHelp",
      },
      ok: false,
    });
  });

  it("reports schema errors with config paths", async () => {
    const dir = tempDir("taizn-invalid-config-");
    writeFileSync(join(dir, "taizn.json"), '{"build":{"command":[]}}\n');

    const result = await runTaiznInProcess(["package"], dir);

    assert.strictEqual(result.status, 1);
    assert.include(result.stderr, "Invalid taizn.json:");
    assert.include(result.stderr, "command");
    assert.include(result.stderr, "widget");
    assert.notInclude(result.stderr, "ParseError");
  });
});

const DescribeJsonSchema = Schema.Struct({
  commands: Schema.Array(
    Schema.Struct({
      command: Schema.String,
      fieldMask: Schema.Boolean,
      flags: Schema.Array(Schema.String),
      purpose: Schema.String,
    }),
  ),
  name: Schema.String,
  schemaVersion: Schema.Literal(2),
});

type DescribeJson = typeof DescribeJsonSchema.Type;

const parseDescribeJson = (text: string): DescribeJson => {
  const described: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(DescribeJsonSchema)(described);
};
