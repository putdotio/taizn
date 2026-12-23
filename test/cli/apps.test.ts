import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { runTaiznInProcess, spawnTaizn, tempDir } from "../support/cli.js";
import { createToolingFixture, itReapsHungCommand } from "../support/fixtures.js";

describe("taizn cli", () => {
  it("lists installed Tizen applications without requiring a project config", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["apps", "example"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
    });

    assert.strictEqual(result.status, 0);
    assert.include(result.stdout, 'Installed Tizen applications matching "example"');
    assert.include(result.stdout, "- Example App (Example.app)");
    assert.notInclude(result.stdout, "Other App");
  });

  it("lists installed Tizen applications as JSON", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["apps", "--json", "example"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const inventory = parseApplicationsJson(result.stdout);
    assert.deepStrictEqual(inventory, {
      applications: [{ id: "Example.app", name: "Example App" }],
      query: "example",
      target: "127.0.0.1:26101",
    });
  });

  it("applies field masks to structured read output", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(
      ["apps", "--json", "--fields", "target", "example"],
      dir,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
        TAIZN_TARGET: "127.0.0.1:26101",
      },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    assert.deepStrictEqual(JSON.parse(result.stdout), { target: "127.0.0.1:26101" });
  });

  it("applies field masks through array entries", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(
      ["apps", "--json", "--fields", "applications.0.id", "example"],
      dir,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
        TAIZN_TARGET: "127.0.0.1:26101",
      },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    assert.deepStrictEqual(JSON.parse(result.stdout), {
      applications: { 0: { id: "Example.app" } },
    });

    const length = await runTaiznInProcess(
      ["apps", "--json", "--fields", "applications.length", "example"],
      dir,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
        TAIZN_TARGET: "127.0.0.1:26101",
      },
    );

    assert.strictEqual(length.status, 0);
    assert.deepStrictEqual(JSON.parse(length.stdout), { applications: { length: 1 } });
  });

  it("prints only JSON for installed applications when auto-picking one target", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["apps", "--json"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const inventory = parseApplicationsJson(result.stdout);
    assert.deepStrictEqual(inventory.applications, [
      { id: "Example.app", name: "Example App" },
      { id: "Other.app", name: "Other App" },
    ]);
    assert.strictEqual(inventory.target, "127.0.0.1:26101");
  });

  it("launches an installed Tizen application without requiring a project config", () => {
    const dir = createToolingFixture();

    const result = spawnTaizn(["launch", "Example.app"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(result.status, 0);
    assert.include(result.stdout, "fake-tizen run -p Example.app -s 127.0.0.1:26101");
    assert.include(result.stdout, "Launched Example App (Example.app) on 127.0.0.1:26101");
  });

  it("rejects ambiguous installed application launch queries", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["launch", "app"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(result.status, 1);
    assert.include(result.stderr, 'Multiple installed Tizen applications matched "app"');
    assert.notInclude(result.stderr, "Error:");
  });

  it("proves an installed Tizen application without requiring a project config", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["prove", "Example.app"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(result.status, 0);
    assert.include(result.stdout, "Tizen target: 127.0.0.1:26101");
    assert.include(result.stdout, "Installed application: Example App (Example.app)");
    assert.include(result.stdout, "fake-tizen run -p Example.app -s 127.0.0.1:26101");
    assert.include(result.stdout, "Launch proof: Example.app started on 127.0.0.1:26101");
  });

  it("prints structured proof as JSON", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["prove", "--json", "Example.app"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const proof = parseProofJson(result.stdout);
    assert.deepStrictEqual(proof.application, { id: "Example.app", name: "Example App" });
    assert.strictEqual(proof.launch.started, true);
    assert.include(proof.launch.output, "fake-tizen run -p Example.app -s 127.0.0.1:26101");
    assert.strictEqual(proof.target, "127.0.0.1:26101");
  });

  it("does not claim dry-run proofs launched the app", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["prove", "--dry-run", "Example.app"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(result.status, 0);
    assert.include(result.stdout, "Launch proof dry-run");
    assert.notInclude(result.stdout, "started on");
  });

  it("returns structured errors in JSON mode", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["prove", "--json", "../Example.app"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(result.status, 1);
    assert.strictEqual(result.stdout, "");
    assert.deepStrictEqual(JSON.parse(result.stderr), {
      error: {
        message: "Invalid application query: path traversal segments are not allowed",
        type: "InvalidInput",
      },
      ok: false,
    });
  });

  it("writes proof artifacts inside the app directory", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(
      ["prove", "--artifact", ".taizn/proof.json", "Example.app"],
      dir,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
        TAIZN_TARGET: "127.0.0.1:26101",
        TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
      },
    );

    assert.strictEqual(result.status, 0);
    const proof = parseProofJson(readFileSync(join(dir, ".taizn/proof.json"), "utf8"));
    assert.strictEqual(proof.application.id, "Example.app");
  });

  it("rejects proof artifact paths outside the app directory", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(
      ["prove", "--artifact", "../proof.json", "Example.app"],
      dir,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
        TAIZN_TARGET: "127.0.0.1:26101",
        TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
      },
    );

    assert.strictEqual(result.status, 1);
    assert.include(result.stderr, "output path must stay inside the app directory");
  });

  for (const kind of ["parent", "file", "dangling", "nested"] as const) {
    it(`rejects proof artifacts through an outside ${kind} symlink`, async () => {
      const dir = createToolingFixture();
      const outside = tempDir("taizn-outside-");
      const destination = join(outside, "proof.json");

      if (kind !== "dangling") {
        writeFileSync(destination, "untouched");
      }

      mkdirSync(join(dir, ".taizn"), { recursive: true });

      const artifact =
        kind === "parent" || kind === "nested" ? ".taizn/link/new/proof.json" : ".taizn/proof.json";

      if (kind === "parent" || kind === "nested") {
        symlinkSync(outside, join(dir, ".taizn/link"));

        if (kind === "nested") {
          symlinkSync(join(dir, ".taizn/link"), join(dir, ".taizn/alias"));
        }
      } else {
        symlinkSync(destination, join(dir, ".taizn/proof.json"));
      }

      const result = await runTaiznInProcess(
        [
          "prove",
          "--artifact",
          kind === "nested" ? ".taizn/alias/new/proof.json" : artifact,
          "Example.app",
        ],
        dir,
        {
          TAIZN_SDB: join(dir, "fake-sdb.mjs"),
          TAIZN_TARGET: "127.0.0.1:26101",
          TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
        },
      );

      assert.strictEqual(result.status, 1);
      assert.include(result.stderr, "output path must stay inside the app directory");
      assert.isFalse(existsSync(join(outside, "new")));

      if (kind === "dangling") {
        assert.isFalse(existsSync(destination));
      } else {
        assert.strictEqual(readFileSync(destination, "utf8"), "untouched");
      }
    });
  }

  it("writes artifacts through internal links in a symlinked app checkout", async () => {
    const dir = createToolingFixture();
    const parent = tempDir("taizn-checkout-link-");
    const checkout = join(parent, "app");
    symlinkSync(dir, checkout);
    mkdirSync(join(dir, "proofs"));
    symlinkSync(join(dir, "proofs"), join(dir, "artifacts"));

    const result = await runTaiznInProcess(
      ["prove", "--artifact", "artifacts/new/proof.json", "Example.app"],
      checkout,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
        TAIZN_TARGET: "127.0.0.1:26101",
        TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
      },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(
      parseProofJson(readFileSync(join(dir, "proofs/new/proof.json"), "utf8")).application.id,
      "Example.app",
    );
  });

  it("prints only JSON for structured proof when auto-picking one target", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["prove", "--json", "Example.app"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const proof = parseProofJson(result.stdout);
    assert.deepStrictEqual(proof.application, { id: "Example.app", name: "Example App" });
    assert.strictEqual(proof.target, "127.0.0.1:26101");
  });

  it("keeps dry-run launch JSON quiet when auto-picking one target", async () => {
    const dir = createToolingFixture();

    const result = await runTaiznInProcess(["launch", "--dry-run", "Example.app"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    assert.strictEqual(JSON.parse(result.stdout).target, "127.0.0.1:26101");
  });

  itReapsHungCommand({ args: ["apps", "--json"], stage: "applist", tool: "sdb" });

  itReapsHungCommand({ args: ["prove", "--json", "Example.app"], stage: "run", tool: "tizen" });
});

const ProofJsonSchema = Schema.Struct({
  application: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
  }),
  launch: Schema.Struct({
    output: Schema.String,
    started: Schema.Boolean,
  }),
  target: Schema.String,
});

type ProofJson = typeof ProofJsonSchema.Type;

const ApplicationsJsonSchema = Schema.Struct({
  applications: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
    }),
  ),
  query: Schema.optional(Schema.String),
  target: Schema.String,
});

type ApplicationsJson = typeof ApplicationsJsonSchema.Type;

const parseProofJson = (text: string): ProofJson => {
  const proof: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(ProofJsonSchema)(proof);
};

const parseApplicationsJson = (text: string): ApplicationsJson => {
  const inventory: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(ApplicationsJsonSchema)(inventory);
};
