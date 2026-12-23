import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Predicate, Redacted, Schema } from "effect";
import { WebSocketServer } from "ws";
import { TaiznEnv } from "../../src/env.js";
import { fetchSamsungTvInfo, sendSamsungTvKeys } from "../../src/remote.js";
import { TaiznSystem } from "../../src/runtime.js";
import { runTaiznInProcess, tempDir } from "../support/cli.js";
import { waitForHttpServer, waitForServer } from "../support/servers.js";

describe("taizn cli", () => {
  it("rejects partial Samsung TV remote ports", async () => {
    const dir = tempDir("taizn-tv-port-");

    const result = await runTaiznInProcess(["tv", "info"], dir, {
      TAIZN_TV_HOST: "127.0.0.1",
      TAIZN_TV_PORT: "8002abc",
    });

    assert.strictEqual(result.status, 1);
    assert.include(result.stderr, "Invalid TAIZN environment:");
    assert.include(result.stderr, "TAIZN_TV_PORT must be an integer between 1 and 65535");
  });

  it("lets Samsung TV env overrides bypass malformed remote state", async () => {
    const dir = tempDir("taizn-tv-remote-invalid-");
    mkdirSync(join(dir, ".taizn"), { recursive: true });
    writeFileSync(join(dir, ".taizn/remote.json"), "{bad\n");

    const result = await runTaiznInProcess(["tv", "pair"], dir, {
      TAIZN_TV_HOST: "127.0.0.1",
      TAIZN_TV_PORT: "9",
      TAIZN_TV_PROTOCOL: "ws",
    });

    assert.strictEqual(result.status, 1);
    assert.include(result.stderr, "Samsung TV remote connection failed");
    assert.notInclude(result.stderr, "Invalid");
  });

  it("reads Samsung TV info from a configured info port", async () => {
    const dir = tempDir("taizn-tv-info-port-");

    const server = createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          device: {
            TokenAuthSupport: "true",
            developerIP: "127.0.0.1",
            developerMode: "1",
            ip: "127.0.0.1",
            modelName: "Fixture TV",
          },
          isSupport: JSON.stringify({ remote_available: "true" }),
          name: "Fixture",
          remote: "1.0",
        }),
      );
    });

    try {
      await waitForHttpServer(server);
      const address = server.address();

      if (!address || Predicate.isString(address)) {
        throw new Error("Expected TCP HTTP test server address.");
      }

      const result = await runTaiznInProcess(["tv", "info"], dir, {
        TAIZN_TV_HOST: "127.0.0.1",
        TAIZN_TV_INFO_PORT: String(address.port),
      });

      assert.strictEqual(result.status, 0);
      assert.include(result.stdout, "Samsung TV: Fixture");
      assert.include(result.stdout, "model: Fixture TV");
    } finally {
      server.close();
    }
  });

  it("reads Samsung TV info as JSON", async () => {
    const dir = tempDir("taizn-tv-info-json-");

    const server = createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          device: {
            TokenAuthSupport: "true",
            developerIP: "127.0.0.1",
            developerMode: "1",
            ip: "127.0.0.1",
            modelName: "Fixture TV",
          },
          isSupport: JSON.stringify({ remote_available: "true" }),
          name: "Fixture &amp; TV",
          remote: "1.0",
          type: "Samsung SmartTV",
          uri: "http://127.0.0.1/api/v2/",
        }),
      );
    });

    try {
      await waitForHttpServer(server);
      const address = server.address();

      if (!address || Predicate.isString(address)) {
        throw new Error("Expected TCP HTTP test server address.");
      }

      const result = await runTaiznInProcess(["tv", "info", "--json"], dir, {
        TAIZN_TV_HOST: "127.0.0.1",
        TAIZN_TV_INFO_PORT: String(address.port),
      });

      assert.strictEqual(result.status, 0);
      assert.strictEqual(result.stderr, "");
      const info = parseTvInfoJson(result.stdout);
      assert.deepStrictEqual(info, {
        developer: {
          enabled: true,
          ip: "127.0.0.1",
          mode: "1",
        },
        host: "127.0.0.1",
        infoPort: address.port,
        ip: "127.0.0.1",
        model: "Fixture TV",
        name: "Fixture & TV",
        remote: "1.0",
        remoteAvailable: true,
        tokenAuth: true,
        type: "Samsung SmartTV",
        uri: "http://127.0.0.1/api/v2/",
      });
    } finally {
      server.close();
    }
  });

  it("diagnoses Samsung TV remote state as JSON", async () => {
    const dir = tempDir("taizn-tv-doctor-json-");

    const infoServer = createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          device: {
            TokenAuthSupport: "true",
            developerIP: "127.0.0.1",
            developerMode: "1",
            ip: "127.0.0.1",
            modelName: "Fixture TV",
          },
          isSupport: JSON.stringify({ remote_available: "true" }),
          name: "Fixture &amp; TV",
          remote: "1.0",
          type: "Samsung SmartTV",
          uri: "http://127.0.0.1/api/v2/",
        }),
      );
    });

    const requestUrls: Array<string> = [];

    await waitForHttpServer(infoServer);
    const remoteServer = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await waitForServer(remoteServer);

    const infoAddress = infoServer.address();
    const remoteAddress = remoteServer.address();

    if (!infoAddress || Predicate.isString(infoAddress)) {
      infoServer.close();
      remoteServer.close();
      throw new Error("Expected TCP HTTP test server address.");
    }

    if (!remoteAddress || Predicate.isString(remoteAddress)) {
      infoServer.close();
      remoteServer.close();
      throw new Error("Expected TCP websocket test server address.");
    }

    remoteServer.on("connection", (socket, request) => {
      requestUrls.push(request.url ?? "");
      socket.send(
        JSON.stringify({
          data: {
            id: "test-client",
          },
          event: "ms.channel.connect",
        }),
      );
    });

    try {
      mkdirSync(join(dir, ".taizn"), { recursive: true });
      writeFileSync(
        join(dir, ".taizn/remote.json"),
        `${JSON.stringify(
          {
            host: "127.0.0.1",
            name: "fixture",
            port: remoteAddress.port,
            protocol: "ws",
            token: "fixture-token",
          },
          null,
          2,
        )}\n`,
      );

      const result = await runTaiznInProcess(["tv", "doctor", "--connect", "--json"], dir, {
        TAIZN_TV_HOST: "127.0.0.1",
        TAIZN_TV_INFO_PORT: String(infoAddress.port),
      });

      assert.strictEqual(result.status, 0);
      assert.strictEqual(result.stderr, "");
      assert.notInclude(result.stdout, "fixture-token");
      assert.include(requestUrls[0] ?? "", "token=fixture-token");
      assert.deepStrictEqual(parseTvDoctorJson(result.stdout), {
        host: "127.0.0.1",
        hostSource: "env",
        info: {
          developer: {
            enabled: true,
            ip: "127.0.0.1",
            mode: "1",
          },
          ip: "127.0.0.1",
          model: "Fixture TV",
          name: "Fixture & TV",
          ok: true,
          port: infoAddress.port,
          remote: "1.0",
          remoteAvailable: true,
          tokenAuth: true,
          type: "Samsung SmartTV",
          uri: "http://127.0.0.1/api/v2/",
        },
        remote: {
          connection: {
            ok: true,
            tested: true,
            tokenReturned: true,
          },
          name: "fixture",
          port: remoteAddress.port,
          protocol: "ws",
          target: `ws://127.0.0.1:${remoteAddress.port}`,
          timeoutMs: 30_000,
          tokenConfigured: true,
          tokenSource: "state",
        },
        state: {
          host: "127.0.0.1",
          name: "fixture",
          path: join(realpathSync(dir), ".taizn/remote.json"),
          port: remoteAddress.port,
          protocol: "ws",
          status: "valid",
          tokenConfigured: true,
        },
      });
    } finally {
      infoServer.close();
      remoteServer.close();
    }
  });

  it("reports a non-JSON Samsung TV info body as a connection failure", async () => {
    const server = createServer((_request, response) => {
      response.end("<html></html>");
    });

    try {
      await waitForHttpServer(server);
      const address = server.address();

      if (!address || Predicate.isString(address)) {
        throw new Error("Expected TCP HTTP test server address.");
      }

      const error = await Effect.runPromise(
        fetchSamsungTvInfo("127.0.0.1", { port: address.port }).pipe(Effect.flip),
      );

      assert.strictEqual(error._tag, "TvRemoteConnectionFailed");
    } finally {
      server.close();
    }
  });

  it("times out stalled Samsung TV info requests", async () => {
    const server = createServer((_request, _response) => {});

    try {
      await waitForHttpServer(server);
      const address = server.address();

      if (!address || Predicate.isString(address)) {
        throw new Error("Expected TCP HTTP test server address.");
      }

      let error: unknown;

      try {
        await Effect.runPromise(
          fetchSamsungTvInfo("127.0.0.1", {
            port: address.port,
            timeoutMs: 10,
          }),
        );
      } catch (error_) {
        error = error_;
      }

      assert.include(String(error), "Timed out waiting for Samsung TV remote response");
    } finally {
      server.close();
    }
  });

  it("pairs and sends Samsung TV remote keys", async () => {
    const dir = tempDir("taizn-tv-remote-");
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    const receivedKeys: Array<string> = [];
    const requestUrls: Array<string> = [];

    await waitForServer(server);

    const address = server.address();

    if (!address || Predicate.isString(address)) {
      server.close();
      throw new Error("Expected TCP websocket test server address.");
    }

    server.on("connection", (socket, request) => {
      requestUrls.push(request.url ?? "");
      socket.send(
        JSON.stringify({
          data: {
            clients: [
              {
                attributes: { token: "other-token" },
                id: "other-client",
                isHost: false,
              },
              {
                attributes: { token: "test-token" },
                id: "test-client",
                isHost: false,
              },
            ],
            id: "test-client",
          },
          event: "ms.channel.connect",
        }),
      );
      socket.on("message", (data) => {
        receivedKeys.push(data.toString());
      });
    });

    try {
      mkdirSync(join(dir, ".taizn"), { recursive: true });
      writeFileSync(
        join(dir, ".taizn/remote.json"),
        `${JSON.stringify(
          {
            host: "127.0.0.1",
            name: "stale-name",
            port: address.port,
            protocol: "ws",
            token: "stale-token",
          },
          null,
          2,
        )}\n`,
      );

      const pair = await runTaiznInProcess(["tv", "pair"], dir);

      assert.strictEqual(pair.status, 0);
      assert.notInclude(pair.stdout, "test-token");
      assert.notInclude(requestUrls[0] ?? "", "token=stale-token");
      assert.include(readFileSync(join(dir, ".taizn/remote.json"), "utf8"), "test-token");
      assert.strictEqual(statSync(join(dir, ".taizn/remote.json")).mode & 0o777, 0o600);

      const shown = await runTaiznInProcess(["tv", "pair", "--show-token"], dir);

      assert.strictEqual(shown.status, 0);
      assert.include(shown.stdout, "TAIZN_TV_TOKEN=test-token");

      const press = await runTaiznInProcess(
        ["tv", "press", "--delay-ms", "1", "KEY_UP", "KEY_ENTER"],
        dir,
      );

      assert.strictEqual(press.status, 0);
      assert.include(press.stdout, "Sent Samsung TV remote keys: KEY_UP, KEY_ENTER");
      assert.lengthOf(receivedKeys, 2);
      assert.include(receivedKeys[0] ?? "", '"DataOfCmd":"KEY_UP"');
      assert.include(receivedKeys[1] ?? "", '"DataOfCmd":"KEY_ENTER"');

      const jsonPress = await runTaiznInProcess(["tv", "press", "--json", "KEY_LEFT"], dir);

      assert.strictEqual(jsonPress.status, 0);
      assert.strictEqual(jsonPress.stderr, "");
      assert.deepStrictEqual(parseTvPressJson(jsonPress.stdout), {
        delayMs: 250,
        keyCount: 1,
        keys: ["KEY_LEFT"],
        target: {
          host: "127.0.0.1",
          port: address.port,
          protocol: "ws",
          url: `ws://127.0.0.1:${address.port}`,
        },
      });
      assert.lengthOf(receivedKeys, 3);
      assert.include(receivedKeys[2] ?? "", '"DataOfCmd":"KEY_LEFT"');

      writeFileSync(
        join(dir, "keys.json"),
        JSON.stringify({ delayMs: 1, steps: [{ keys: ["KEY_DOWN", "KEY_ENTER"] }] }),
      );

      const script = await runTaiznInProcess(
        ["tv", "script", "--json", "--file", "keys.json"],
        dir,
      );

      assert.strictEqual(script.status, 0);
      assert.strictEqual(script.stderr, "");
      assert.strictEqual(parseTvScriptJson(script.stdout).keyCount, 2);
      assert.lengthOf(receivedKeys, 5);
      assert.include(receivedKeys[3] ?? "", '"DataOfCmd":"KEY_DOWN"');
      assert.include(receivedKeys[4] ?? "", '"DataOfCmd":"KEY_ENTER"');
    } finally {
      server.close();
    }
  });

  it("closes Samsung TV remote sockets when the Effect is interrupted", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await waitForServer(server);

    const address = server.address();

    if (!address || Predicate.isString(address)) {
      server.close();
      throw new Error("Expected TCP websocket test server address.");
    }

    const connected = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    server.once("connection", (socket) => {
      connected.resolve();
      socket.once("close", () => closed.resolve());
    });

    const env = TaiznEnv.make({
      tvHost: "127.0.0.1",
      tvPort: address.port,
      tvProtocol: "ws",
      tvTimeoutMs: 30_000,
      tvToken: Redacted.make("test-token"),
      variant: "development",
    });

    const fiber = Effect.runFork(
      sendSamsungTvKeys(env, ["KEY_ENTER"]).pipe(
        Effect.provide(TaiznSystem.Live.pipe(Layer.provideMerge(NodeServices.layer))),
      ),
    );

    try {
      await connected.promise;
      await Effect.runPromise(Fiber.interrupt(fiber));
      await Promise.race([
        closed.promise,
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("Interrupted websocket did not close")), 1000);
        }),
      ]);
      assert.strictEqual(server.clients.size, 0);
    } finally {
      server.close();
    }
  });

  it("dry-runs Samsung TV remote scripts from JSON", async () => {
    const dir = tempDir("taizn-tv-script-");
    writeFileSync(
      join(dir, "keys.json"),
      JSON.stringify({ delayMs: 1, steps: [{ keys: ["KEY_UP", "KEY_ENTER"] }] }),
    );

    const result = await runTaiznInProcess(
      ["tv", "script", "--dry-run", "--json", "--file", "keys.json"],
      dir,
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const script = parseTvScriptJson(result.stdout);
    assert.strictEqual(script.dryRun, true);
    assert.strictEqual(script.keyCount, 2);
  });

  it("dry-runs Samsung TV remote keys without a paired token", async () => {
    const dir = tempDir("taizn-tv-press-dry-run-");

    const result = await runTaiznInProcess(
      ["tv", "press", "--dry-run", "--json", "KEY_HOME"],
      dir,
      {
        TAIZN_TV_HOST: "127.0.0.1",
      },
    );

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    const press = JSON.parse(result.stdout);
    assert.strictEqual(press.dryRun, true);
    assert.strictEqual(press.keyCount, 1);
    assert.deepStrictEqual(press.keys, ["KEY_HOME"]);
    assert.strictEqual(press.target.url, "wss://127.0.0.1:8002");
  });
});

const TvInfoJsonSchema = Schema.Struct({
  developer: Schema.Struct({
    enabled: Schema.optional(Schema.Boolean),
    ip: Schema.optional(Schema.String),
    mode: Schema.optional(Schema.String),
  }),
  host: Schema.String,
  infoPort: Schema.Finite,
  ip: Schema.String,
  model: Schema.optional(Schema.String),
  name: Schema.String,
  remote: Schema.optional(Schema.String),
  remoteAvailable: Schema.optional(Schema.Boolean),
  tokenAuth: Schema.optional(Schema.Boolean),
  type: Schema.optional(Schema.String),
  uri: Schema.optional(Schema.String),
});

type TvInfoJson = typeof TvInfoJsonSchema.Type;

const TvPressJsonSchema = Schema.Struct({
  delayMs: Schema.Finite,
  keyCount: Schema.Finite,
  keys: Schema.Array(Schema.String),
  target: Schema.Struct({
    host: Schema.String,
    port: Schema.Finite,
    protocol: Schema.Literals(["ws", "wss"]),
    url: Schema.String,
  }),
});

type TvPressJson = typeof TvPressJsonSchema.Type;

const DiagnosticErrorJsonSchema = Schema.Struct({
  details: Schema.optional(Schema.String),
  file: Schema.optional(Schema.String),
  message: Schema.String,
  target: Schema.optional(Schema.String),
  type: Schema.String,
});

const TvDoctorJsonSchema = Schema.Struct({
  host: Schema.optional(Schema.String),
  hostSource: Schema.String,
  info: Schema.Struct({
    developer: Schema.optional(
      Schema.Struct({
        enabled: Schema.optional(Schema.Boolean),
        ip: Schema.optional(Schema.String),
        mode: Schema.optional(Schema.String),
      }),
    ),
    error: Schema.optional(DiagnosticErrorJsonSchema),
    ip: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    ok: Schema.Boolean,
    port: Schema.Finite,
    remote: Schema.optional(Schema.String),
    remoteAvailable: Schema.optional(Schema.Boolean),
    tokenAuth: Schema.optional(Schema.Boolean),
    type: Schema.optional(Schema.String),
    uri: Schema.optional(Schema.String),
  }),
  remote: Schema.Struct({
    connection: Schema.Struct({
      error: Schema.optional(DiagnosticErrorJsonSchema),
      ok: Schema.optional(Schema.Boolean),
      reason: Schema.optional(Schema.String),
      tested: Schema.Boolean,
      tokenReturned: Schema.optional(Schema.Boolean),
    }),
    name: Schema.String,
    port: Schema.Finite,
    protocol: Schema.Literals(["ws", "wss"]),
    target: Schema.optional(Schema.String),
    timeoutMs: Schema.Finite,
    tokenConfigured: Schema.Boolean,
    tokenSource: Schema.String,
  }),
  state: Schema.Struct({
    error: Schema.optional(DiagnosticErrorJsonSchema),
    host: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    path: Schema.String,
    port: Schema.optional(Schema.Finite),
    protocol: Schema.optional(Schema.Literals(["ws", "wss"])),
    status: Schema.String,
    tokenConfigured: Schema.Boolean,
  }),
  target: Schema.optional(Schema.String),
});

type TvDoctorJson = typeof TvDoctorJsonSchema.Type;

const TvScriptJsonSchema = Schema.Struct({
  dryRun: Schema.Boolean,
  file: Schema.String,
  keyCount: Schema.Finite,
  steps: Schema.Array(
    Schema.Struct({
      delayMs: Schema.Finite,
      keys: Schema.Array(Schema.String),
    }),
  ),
});

type TvScriptJson = typeof TvScriptJsonSchema.Type;

const parseTvInfoJson = (text: string): TvInfoJson => {
  const info: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(TvInfoJsonSchema)(info);
};

const parseTvPressJson = (text: string): TvPressJson => {
  const press: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(TvPressJsonSchema)(press);
};

const parseTvDoctorJson = (text: string): TvDoctorJson => {
  const doctor: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(TvDoctorJsonSchema)(doctor);
};

const parseTvScriptJson = (text: string): TvScriptJson => {
  const script: unknown = JSON.parse(text);

  return Schema.decodeUnknownSync(TvScriptJsonSchema)(script);
};
