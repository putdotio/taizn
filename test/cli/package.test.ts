import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { assert, describe, it, vi } from "@effect/vitest";
import { Effect, Predicate, Schema } from "effect";
import { probeAssetUrls } from "../../src/assets.js";
import { runTaiznInProcess } from "../support/cli.js";
import { createPackageFixture } from "../support/fixtures.js";
import { waitForHttpServer } from "../support/servers.js";

describe("taizn cli", () => {
  it("creates the signing profile without leaking taizn secrets to the Tizen CLI", async () => {
    const dir = createPackageFixture();
    mkdirSync(join(dir, ".taizn/certificates"), { recursive: true });
    writeFileSync(join(dir, ".taizn/certificates/author.p12"), "author");
    writeFileSync(join(dir, ".taizn/certificates/distributor.p12"), "distributor");
    writeFileSync(
      join(dir, "fake-tizen.mjs"),
      `#!/usr/bin/env node
        import { writeFileSync } from "node:fs";
        writeFileSync("profile-call.json", JSON.stringify({
          args: process.argv.slice(2),
          taiznKeys: Object.keys(process.env).filter((key) => key.startsWith("TAIZN_")),
        }));
      `,
    );
    chmodSync(join(dir, "fake-tizen.mjs"), 0o755);

    const missing = await runTaiznInProcess(["profile"], dir, {
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(missing.status, 1);
    assert.include(
      missing.stderr,
      "TAIZN_CERT_PASSWORD is required to create the signing profile.",
    );

    const created = await runTaiznInProcess(["profile"], dir, {
      TAIZN_CERT_PASSWORD: "author-secret",
      TAIZN_DIST_PASSWORD: "dist-secret",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
      TAIZN_TV_TOKEN: "tv-secret",
    });

    assert.strictEqual(created.status, 0);
    const call = JSON.parse(readFileSync(join(dir, "profile-call.json"), "utf8"));
    assert.deepStrictEqual(call.taiznKeys, []);
    assert.include(call.args, "author-secret");
    assert.include(call.args, "dist-secret");

    const blankDist = await runTaiznInProcess(["profile"], dir, {
      TAIZN_CERT_PASSWORD: "author-secret",
      TAIZN_DIST_PASSWORD: "",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(blankDist.status, 0);
    assert.include(readFileSync(join(dir, "profile-call.json"), "utf8"), '"-dp","author-secret"');

    chmodSync(join(dir, "fake-tizen.mjs"), 0o644);

    const unrunnable = await runTaiznInProcess(["profile"], dir, {
      TAIZN_CERT_PASSWORD: "author-secret",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(unrunnable.status, 1);
    assert.include(unrunnable.stderr, "PermissionDenied");
    assert.notInclude(unrunnable.stderr, "author-secret");
  });

  it("dry-runs mutating package and run commands", async () => {
    const dir = createPackageFixture();

    const packageResult = await runTaiznInProcess(["package", "--dry-run"], dir, {
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    const runResult = await runTaiznInProcess(["run", "--dry-run"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(packageResult.status, 0);
    assert.strictEqual(JSON.parse(packageResult.stdout).dryRun, true);
    assert.strictEqual(runResult.status, 0);
    assert.strictEqual(JSON.parse(runResult.stdout).dryRun, true);
  });

  it("dry-runs configured hosted asset probes", async () => {
    const dir = createPackageFixture();

    const result = await runTaiznInProcess(["probe", "hosted-assets", "--dry-run", "--json"], dir, {
      TAIZN_VARIANT: "production",
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const probe = parseProbeJson(result.stdout);
    assert.deepStrictEqual(probe.urls, [
      "https://example.com/assets/main.css",
      "https://example.com/assets/main.js",
    ]);
  });

  it("validates hosted asset URLs during dry-run", async () => {
    const dir = createPackageFixture();

    const result = await runTaiznInProcess(
      ["probe", "hosted-assets", "--dry-run", "--json", "not-a-url"],
      dir,
    );

    assert.strictEqual(result.status, 1);
    assert.include(result.stderr, "Invalid asset URL");
  });

  it("fails hosted asset probes when any fetch fails", async () => {
    const dir = createPackageFixture();

    const server = createServer((_request, response) => {
      response.writeHead(404);
      response.end("missing");
    });

    try {
      await waitForHttpServer(server);
      const address = server.address();

      if (!address || Predicate.isString(address)) {
        throw new Error("Expected TCP HTTP test server address.");
      }

      const result = await runTaiznInProcess(
        ["probe", "hosted-assets", "--json", `http://127.0.0.1:${address.port}/missing.js`],
        dir,
      );

      assert.strictEqual(result.status, 1);
      const probe = JSON.parse(result.stdout);
      assert.strictEqual(probe.probes[0]?.ok, false);
      assert.include(result.stderr, "hosted asset probe");
    } finally {
      server.close();
    }
  });

  it("closes successful hosted asset response bodies", async () => {
    let resolveClosed: (() => void) | undefined;

    const responseClosed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });

    const server = createServer((_request, response) => {
      response.once("close", () => resolveClosed?.());
      response.writeHead(200, { "content-type": "application/javascript" });
      response.write("export const ready = true;\n");
    });

    try {
      await waitForHttpServer(server);
      const address = server.address();

      if (!address || Predicate.isString(address)) {
        throw new Error("Expected TCP HTTP test server address.");
      }

      const probes = await Effect.runPromise(
        probeAssetUrls([`http://127.0.0.1:${address.port}/stream.js`]),
      );

      assert.deepStrictEqual(probes, [
        {
          ok: true,
          status: 200,
          type: "script",
          url: `http://127.0.0.1:${address.port}/stream.js`,
        },
      ]);

      await Promise.race([
        responseClosed,
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("Expected asset response body to close.")), 1000);
        }),
      ]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("preserves successful probes when response cleanup fails", async () => {
    const body = new ReadableStream({
      cancel: () => Promise.reject(new Error("stream cleanup failed")),
    });

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(body, { status: 200 }));

    try {
      const probes = await Effect.runPromise(probeAssetUrls(["https://example.com/stream.js"]));

      assert.deepStrictEqual(probes, [
        {
          ok: true,
          status: 200,
          type: "script",
          url: "https://example.com/stream.js",
        },
      ]);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("runs the configured widget variant on the target", async () => {
    const dir = createPackageFixture();

    const result = await runTaiznInProcess(["run"], dir, {
      TAIZN_SDB: join(dir, "fake-sdb.mjs"),
      TAIZN_TARGET: "127.0.0.1:26101",
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
      TAIZN_VARIANT: "production",
    });

    assert.strictEqual(result.status, 0);
    assert.include(result.stdout, "Launched Example.app");
    assert.include(readFileSync(join(dir, "run-args.json"), "utf8"), '"Example.app"');
    assert.include(readFileSync(join(dir, "run-args.json"), "utf8"), '"-s"');
    assert.include(readFileSync(join(dir, "run-args.json"), "utf8"), '"127.0.0.1:26101"');
  });

  it("uses variant widget overrides when staging the package", async () => {
    const dir = createPackageFixture();

    const development = await runTaiznInProcess(["package"], dir, {
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
    });

    assert.strictEqual(development.status, 0);
    assert.include(
      readFileSync(join(dir, ".taizn/build/stage/index.html"), "utf8"),
      'src="./js/main.js"',
    );
    assert.include(
      readFileSync(join(dir, ".taizn/build/stage/index.html"), "utf8"),
      'href="./css/main.css"',
    );

    const production = await runTaiznInProcess(["package"], dir, {
      TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
      TAIZN_VARIANT: "production",
    });

    assert.strictEqual(production.status, 0);

    const stagedHtml = readFileSync(join(dir, ".taizn/build/stage/index.html"), "utf8");

    assert.include(stagedHtml, 'src="https://example.com/assets/main.js"');
    assert.include(stagedHtml, 'href="https://example.com/assets/main.css"');
    assert.notInclude(stagedHtml, 'src="./js/main.js"');
    assert.throws(() => readFileSync(join(dir, ".taizn/build/stage/css/main.css.map")));
    assert.throws(() => readFileSync(join(dir, ".taizn/build/stage/js/main.js.map")));
  });
});

const ProbeJsonSchema = Schema.Struct({
  urls: Schema.Array(Schema.String),
});

type ProbeJson = typeof ProbeJsonSchema.Type;

const parseProbeJson = (text: string): ProbeJson => {
  const probe: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(ProbeJsonSchema)(probe);
};
