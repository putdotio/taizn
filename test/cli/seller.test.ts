import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { assert, describe, it } from "@effect/vitest";
import { Predicate, Schema } from "effect";
import { WebSocketServer } from "ws";
import { runTaiznInProcess, tempDir } from "../support/cli.js";
import { waitForHttpServer, waitForServer } from "../support/servers.js";

describe("taizn cli", () => {
  it("dry-runs the human-owned Seller Office login without storing credentials", async () => {
    const dir = tempDir("taizn-seller-login-");

    const result = await runTaiznInProcess(["seller", "login", "--dry-run", "--json"], dir, {
      TAIZN_SELLER_BROWSER: process.execPath,
    });

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    assert.deepStrictEqual(JSON.parse(result.stdout), {
      browser: process.execPath,
      browserProfile: join(realpathSync(dir), ".taizn/seller/chrome-profile"),
      dryRun: true,
      sessionState: join(realpathSync(dir), ".taizn/seller.json"),
      storesCredentials: false,
      url: "https://seller.samsungapps.com/tv/",
    });
  });

  it("picks the Seller Office browser for the host platform", async () => {
    const dir = tempDir("taizn-seller-platform-");

    const result = await runTaiznInProcess(
      ["seller", "login", "--dry-run", "--json"],
      dir,
      { TAIZN_SELLER_BROWSER: undefined },
      { platform: "win32" },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(
      JSON.parse(result.stdout).browser,
      String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`,
    );
  });

  it("reports a missing Seller Office browser session as structured JSON", async () => {
    const dir = tempDir("taizn-seller-missing-");
    const result = await runTaiznInProcess(["seller", "apps", "list", "--json"], dir);

    assert.strictEqual(result.status, 1);
    assert.deepStrictEqual(JSON.parse(result.stderr), {
      error: {
        message: `Seller Office browser session not found: ${join(realpathSync(dir), ".taizn/seller.json")}. Run \`taizn seller login\` first.`,
        type: "SellerSessionNotFound",
      },
      ok: false,
    });
    assert.notInclude(result.stderr, "at ");
  });

  it("lists sanitized Seller Office applications through the local browser adapter", async () => {
    const dir = tempDir("taizn-seller-apps-");

    const fixture = await startFakeSellerBrowser(dir, {
      applications: [
        {
          name: "Example App",
          sellerAppId: "1234567890123",
          status: "For Sale",
          type: "Web",
          updatedAt: "2026-01-02",
        },
      ],
      state: "ready",
    });

    try {
      const result = await runTaiznInProcess(
        ["seller", "apps", "list", "--json", "--artifact", ".taizn/seller-apps.json"],
        dir,
      );

      assert.strictEqual(result.status, 0);
      assert.strictEqual(result.stderr, "");
      const applications = parseSellerApplicationsJson(result.stdout);
      assert.deepStrictEqual(applications, {
        applications: [
          {
            name: "Example App",
            sellerAppId: "1234567890123",
            status: "For Sale",
            type: "Web",
            updatedAt: "2026-01-02",
          },
        ],
        schemaVersion: 1,
      });
      assert.deepStrictEqual(
        JSON.parse(readFileSync(join(dir, ".taizn/seller-apps.json"), "utf8")),
        applications,
      );
      assert.deepStrictEqual(fixture.methods, ["Page.navigate", "Runtime.evaluate"]);
      assert.deepStrictEqual(fixture.httpPaths, ["/json/list"]);
    } finally {
      fixture.close();
    }
  });

  it("sends each Seller Office evaluation retry as a new CDP request", async () => {
    const dir = tempDir("taizn-seller-retry-");
    const fixture = await startFakeSellerBrowser(dir, { applications: [], state: "ready" }, [], 11);
    const warnings: Array<string> = [];
    const onWarning = (warning: Error) => warnings.push(warning.name);
    process.on("warning", onWarning);

    try {
      const result = await runTaiznInProcess(["seller", "apps", "list", "--json"], dir);
      await new Promise((resolve) => {
        setImmediate(resolve);
      });

      assert.strictEqual(result.status, 0);
      assert.strictEqual(fixture.evaluateIds.length, 12);
      assert.strictEqual(new Set(fixture.evaluateIds).size, 12);
      assert.deepStrictEqual(warnings, []);
    } finally {
      process.off("warning", onWarning);
      fixture.close();
    }
  });

  it("fails clearly when Seller Office is signed out", async () => {
    const dir = tempDir("taizn-seller-signed-out-");
    const fixture = await startFakeSellerBrowser(dir, { state: "signedOut" });

    try {
      const result = await runTaiznInProcess(["seller", "apps", "list", "--json"], dir);

      assert.strictEqual(result.status, 1);
      assert.strictEqual(JSON.parse(result.stderr).error.type, "SellerAuthenticationRequired");
      assert.notInclude(result.stderr, "at ");
    } finally {
      fixture.close();
    }
  });

  it("fails closed when the Seller Office application layout drifts", async () => {
    const dir = tempDir("taizn-seller-drift-");

    const fixture = await startFakeSellerBrowser(dir, {
      details: "application card fields are missing",
      state: "drift",
    });

    try {
      const result = await runTaiznInProcess(["seller", "apps", "list", "--json"], dir);

      assert.strictEqual(result.status, 1);
      assert.deepStrictEqual(JSON.parse(result.stderr), {
        error: {
          message: "Seller Office portal layout changed: application card fields are missing",
          type: "SellerPortalDrift",
        },
        ok: false,
      });
    } finally {
      fixture.close();
    }
  });

  it("reports a broken DevTools endpoint as a browser connection failure", async () => {
    const bodies = [
      JSON.stringify([
        { id: "bad-url", type: "page", url: "about:blank", webSocketDebuggerUrl: "not a url" },
      ]),
      JSON.stringify([{ type: 1 }]),
    ];

    for (const body of bodies) {
      const dir = tempDir("taizn-seller-bad-devtools-");

      const server = createServer((_request, response) => {
        response.setHeader("content-type", "application/json");
        response.end(body);
      });

      await waitForHttpServer(server);
      const address = server.address();

      if (!address || Predicate.isString(address)) {
        server.close();
        throw new Error("Expected DevTools HTTP address.");
      }

      mkdirSync(join(dir, ".taizn"), { recursive: true });
      writeFileSync(
        join(dir, ".taizn/seller.json"),
        `${JSON.stringify({ port: address.port, schemaVersion: 1 })}\n`,
      );

      try {
        const result = await runTaiznInProcess(["seller", "apps", "list", "--json"], dir);

        assert.strictEqual(result.status, 1);
        assert.strictEqual(JSON.parse(result.stderr).error.type, "SellerBrowserConnectionFailed");
      } finally {
        server.close();
      }
    }
  });

  it("fails closed when Seller Office leaves a CDP request unanswered", async () => {
    const dir = tempDir("taizn-seller-cdp-timeout-");
    const fixture = await startFakeSellerBrowser(dir, { state: "ready" }, ["Page.navigate"]);

    try {
      const result = await runTaiznInProcess(
        ["seller", "apps", "list", "--json"],
        dir,
        {},
        { sellerTimeoutMs: 500 },
      );

      assert.strictEqual(result.status, 1);
      assert.deepStrictEqual(JSON.parse(result.stderr), {
        error: {
          message:
            "Seller Office browser protocol failed: Page.navigate request 1 timed out after 500ms",
          type: "SellerPortalProtocolError",
        },
        ok: false,
      });
      assert.deepStrictEqual(fixture.methods, ["Page.navigate"]);
    } finally {
      fixture.close();
    }
  });

  for (const stalled of ["page list", "websocket handshake"]) {
    it(`reports a stalled DevTools ${stalled} as a browser connection failure`, async () => {
      const dir = tempDir("taizn-seller-stalled-devtools-");
      const received: Array<string> = [];
      let handshakeSocket: Duplex | undefined;

      const server = createServer((request, response) => {
        received.push("page list");

        if (stalled !== "page list") {
          response.end(
            JSON.stringify([
              {
                id: "fixture-page",
                type: "page",
                url: "about:blank",
                webSocketDebuggerUrl: `ws://${request.headers.host}`,
              },
            ]),
          );
        }
      });

      server.on("upgrade", (_request, socket) => {
        received.push("websocket handshake");
        handshakeSocket = socket;
      });

      await waitForHttpServer(server);
      const address = server.address();

      if (!address || Predicate.isString(address)) {
        server.close();
        throw new Error("Expected DevTools HTTP address.");
      }

      mkdirSync(join(dir, ".taizn"), { recursive: true });
      writeFileSync(
        join(dir, ".taizn/seller.json"),
        `${JSON.stringify({ port: address.port, schemaVersion: 1 })}\n`,
      );

      try {
        const result = await runTaiznInProcess(
          ["seller", "apps", "list", "--json"],
          dir,
          {},
          { sellerTimeoutMs: 500 },
        );

        assert.strictEqual(result.status, 1);
        assert.deepStrictEqual(JSON.parse(result.stderr), {
          error: {
            message: `Seller Office browser connection failed: http://127.0.0.1:${address.port}. Run \`taizn seller login\` again.`,
            type: "SellerBrowserConnectionFailed",
          },
          ok: false,
        });
        assert.strictEqual(received.at(-1), stalled);
      } finally {
        handshakeSocket?.destroy();
        server.close();
      }
    });
  }
});

const SellerApplicationsJsonSchema = Schema.Struct({
  applications: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      sellerAppId: Schema.String,
      status: Schema.String,
      type: Schema.String,
      updatedAt: Schema.optionalKey(Schema.String),
    }),
  ),
  schemaVersion: Schema.Literal(1),
});

type SellerApplicationsJson = typeof SellerApplicationsJsonSchema.Type;

const CdpRequestSchema = Schema.Struct({
  id: Schema.Finite,
  method: Schema.String,
});

const parseSellerApplicationsJson = (text: string): SellerApplicationsJson => {
  const applications: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(SellerApplicationsJsonSchema)(applications);
};

type SellerExtractionFixture = {
  readonly applications?: ReadonlyArray<Readonly<Record<string, string>>>;
  readonly details?: string;
  readonly state: "drift" | "loading" | "ready" | "signedOut";
};

const startFakeSellerBrowser = async (
  dir: string,
  extraction: SellerExtractionFixture,
  unansweredMethods: ReadonlyArray<string> = [],
  loadingEvaluations = 0,
) => {
  const methods: Array<string> = [];
  const evaluateIds: Array<number> = [];
  const httpPaths: Array<string> = [];
  const websocketServer = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await waitForServer(websocketServer);
  const websocketAddress = websocketServer.address();

  if (!websocketAddress || Predicate.isString(websocketAddress)) {
    websocketServer.close();
    throw new Error("Expected Seller Office websocket address.");
  }

  websocketServer.on("connection", (socket) => {
    socket.on("message", (data) => {
      const json: unknown = JSON.parse(data.toString());
      const request = Schema.decodeUnknownSync(CdpRequestSchema)(json);
      methods.push(request.method);

      if (unansweredMethods.includes(request.method)) {
        return;
      }

      if (request.method === "Runtime.evaluate") {
        evaluateIds.push(request.id);
      }

      const value = evaluateIds.length <= loadingEvaluations ? { state: "loading" } : extraction;

      socket.send(
        JSON.stringify({
          id: request.id,
          result:
            request.method === "Runtime.evaluate"
              ? { result: { type: "object", value } }
              : { frameId: "fixture" },
        }),
      );
    });
  });

  const httpServer = createServer((request, response) => {
    httpPaths.push(request.url ?? "");
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify([
        {
          id: "fixture-page",
          type: "page",
          url: "about:blank",
          webSocketDebuggerUrl: `ws://127.0.0.1:${websocketAddress.port}`,
        },
      ]),
    );
  });

  await waitForHttpServer(httpServer);
  const httpAddress = httpServer.address();

  if (!httpAddress || Predicate.isString(httpAddress)) {
    httpServer.close();
    websocketServer.close();
    throw new Error("Expected Seller Office HTTP address.");
  }

  mkdirSync(join(dir, ".taizn"), { recursive: true });
  writeFileSync(
    join(dir, ".taizn/seller.json"),
    `${JSON.stringify({ port: httpAddress.port, schemaVersion: 1 }, null, 2)}\n`,
  );

  return {
    close: () => {
      httpServer.close();
      websocketServer.close();
    },
    evaluateIds,
    httpPaths,
    methods,
  };
};
