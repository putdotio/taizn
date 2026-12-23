import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { NodeServices } from "@effect/platform-node";
import { afterAll, assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Predicate, Schema } from "effect";
import { SellerPortalProtocolError, SellerSessionNotFound } from "../src/errors.js";
import { TaiznSystem } from "../src/runtime.js";
import {
  decodeSellerExtraction,
  defaultSellerBrowser,
  readSellerBrowserState,
  SELLER_APPLICATIONS_EXPRESSION,
  sellerBrowserArgs,
  SellerTimeoutMs,
  waitForDevToolsPort,
} from "../src/seller.js";

type FakeElement = { readonly textContent: string | null };

const element = (textContent: string | null): FakeElement => ({ textContent });

type FakeCard = {
  readonly querySelector: (selector: string) => FakeElement | null;
  readonly querySelectorAll: (selector: string) => ReadonlyArray<FakeElement>;
};

const makeCard = (options: {
  readonly identity?: ReadonlyArray<string | null>;
  readonly status?: ReadonlyArray<string | null>;
  readonly type?: string;
}): FakeCard => ({
  querySelector: (selector) =>
    selector === ".appType" && options.type !== undefined ? element(options.type) : null,
  querySelectorAll: (selector) => {
    if (selector === ".appInfo span") {
      return (options.identity ?? []).map(element);
    }

    if (selector === ".appStatus span") {
      return (options.status ?? []).map(element);
    }

    return [];
  },
});

const decodePageExtraction = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      applications: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, Schema.String))),
      details: Schema.optionalKey(Schema.String),
      state: Schema.Literals(["drift", "loading", "ready", "signedOut"]),
    }),
  ),
);

type PageExtraction = ReturnType<typeof decodePageExtraction>;

const evaluateSellerPage = (
  pathname: string,
  options: {
    readonly cards?: ReadonlyArray<FakeCard>;
    readonly headings?: ReadonlyArray<string>;
  } = {},
): PageExtraction =>
  decodePageExtraction(
    JSON.stringify(
      runInNewContext(SELLER_APPLICATIONS_EXPRESSION, {
        document: {
          querySelectorAll: (selector: string) => {
            if (selector === ".appThumb") {
              return options.cards ?? [];
            }

            if (selector === "h1") {
              return (options.headings ?? []).map(element);
            }

            return [];
          },
        },
        location: { pathname },
      }),
    ),
  );

const systemFor = (dir: string) =>
  Layer.succeed(TaiznSystem)({
    canRunX86_64: Effect.succeed(true),
    cwd: Effect.succeed(dir),
    env: Effect.succeed({}),
    homeDir: Effect.succeed(dir),
    loadEnvFile: () => Effect.void,
    platform: Effect.succeed(process.platform),
    readSecret: () => Effect.succeedNone,
  });

const tempDirs: Array<string> = [];

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);

  return dir;
};

const sellerStateFixture = (state?: string) => {
  const dir = tempDir("taizn-seller-state-");

  if (state !== undefined) {
    mkdirSync(join(dir, ".taizn"), { recursive: true });
    writeFileSync(join(dir, ".taizn/seller.json"), state);
  }

  return dir;
};

describe("seller applications extraction", () => {
  it("reports signedOut on the Samsung login path", () => {
    assert.deepStrictEqual(evaluateSellerPage("/tv/login"), { state: "signedOut" });
  });

  it("reports loading away from the applications route", () => {
    assert.deepStrictEqual(evaluateSellerPage("/tv/dashboard"), { state: "loading" });
  });

  it("reports loading until the Applications heading renders", () => {
    const result = evaluateSellerPage("/tv/tizen-application", {
      cards: [makeCard({ identity: ["Example App", "1234567890123"] })],
      headings: ["Membership"],
    });

    assert.deepStrictEqual(result, { state: "loading" });
  });

  it("extracts sanitized application cards", () => {
    const result = evaluateSellerPage("/tv/tizen-application", {
      cards: [
        makeCard({
          identity: [" Example App ", "1234567890123"],
          status: ["For Sale", "|", "2026-01-02"],
          type: "Web",
        }),
        makeCard({
          identity: ["Other App", "9876543210987"],
          status: ["2026-02-03", "|", "Rejected"],
          type: "Web",
        }),
      ],
      headings: [" Applications "],
    });

    assert.deepStrictEqual(result, {
      applications: [
        {
          name: "Example App",
          sellerAppId: "1234567890123",
          status: "For Sale",
          type: "Web",
          updatedAt: "2026-01-02",
        },
        {
          name: "Other App",
          sellerAppId: "9876543210987",
          status: "Rejected",
          type: "Web",
          updatedAt: "2026-02-03",
        },
      ],
      state: "ready",
    });
  });

  it("omits updatedAt when the card has no date field", () => {
    const result = evaluateSellerPage("/tv/tizen-application", {
      cards: [
        makeCard({
          identity: ["Example App", "1234567890123"],
          status: ["Registering"],
          type: "Web",
        }),
      ],
      headings: ["Applications"],
    });

    assert.notProperty(result.applications?.[0], "updatedAt");
    assert.strictEqual(result.applications?.[0]?.status, "Registering");
  });

  it("reports ready with zero applications", () => {
    const result = evaluateSellerPage("/tv/tizen-application", {
      headings: ["Applications"],
    });

    assert.deepStrictEqual(result, { applications: [], state: "ready" });
  });

  it("fails closed as drift when card fields are missing", () => {
    const result = evaluateSellerPage("/tv/tizen-application", {
      cards: [makeCard({ identity: ["Example App"], status: ["For Sale"], type: "Web" })],
      headings: ["Applications"],
    });

    assert.deepStrictEqual(result, {
      details: "application card fields are missing",
      state: "drift",
    });
  });

  it.effect("produces payloads that satisfy the extraction schema", () =>
    Effect.gen(function* () {
      const raw = {
        result: {
          value: evaluateSellerPage("/tv/tizen-application", {
            cards: [
              makeCard({
                identity: ["Example App", "1234567890123"],
                status: ["For Sale", "|", "2026-01-02"],
                type: "Web",
              }),
            ],
            headings: ["Applications"],
          }),
        },
      };

      const extraction = yield* decodeSellerExtraction(raw);

      assert.strictEqual(extraction.state, "ready");
      assert.strictEqual(extraction.applications?.length, 1);
      assert.strictEqual(extraction.applications?.[0]?.sellerAppId, "1234567890123");
    }),
  );
});

describe("decodeSellerExtraction", () => {
  it.effect("rejects malformed evaluation payloads", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(decodeSellerExtraction({ nonsense: true }));

      assert.strictEqual(error._tag, "SellerPortalProtocolError");
      assert.strictEqual(error.details, "invalid sanitized application result");
    }),
  );

  it.effect("rejects values outside the extraction contract", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        decodeSellerExtraction({ result: { value: { state: "exploded" } } }),
      );

      assert.strictEqual(error._tag, "SellerPortalProtocolError");
    }),
  );
});

describe("seller browser launch construction", () => {
  it("builds localhost-only debugging args around the operator profile", () => {
    assert.deepStrictEqual(sellerBrowserArgs("/tmp/profile"), [
      "--user-data-dir=/tmp/profile",
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "https://seller.samsungapps.com/tv/",
    ]);
  });

  it("picks the platform default Chrome binary", () => {
    assert.strictEqual(
      defaultSellerBrowser("darwin"),
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    );
    assert.strictEqual(
      defaultSellerBrowser("win32"),
      String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`,
    );
    assert.strictEqual(defaultSellerBrowser("linux"), "google-chrome");
  });
});

describe("SellerTimeoutMs", () => {
  it.effect("gives Seller Office 10 seconds by default", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* SellerTimeoutMs, 10_000);
    }),
  );
});

describe("readSellerBrowserState", () => {
  it.effect("fails with SellerSessionNotFound before login", () => {
    const dir = sellerStateFixture();

    return readSellerBrowserState().pipe(
      Effect.flip,
      Effect.map((error) => {
        assert.instanceOf(error, SellerSessionNotFound);
        assert.strictEqual(error.path, join(dir, ".taizn/seller.json"));
      }),
      Effect.provide(Layer.mergeAll(NodeServices.layer, systemFor(dir))),
    );
  });

  it.effect("fails when the session state misses required fields", () => {
    const dir = sellerStateFixture('{"schemaVersion":1}\n');

    return readSellerBrowserState().pipe(
      Effect.flip,
      Effect.map((error) => {
        assert.instanceOf(error, SellerPortalProtocolError);
        assert.include(error.details, "invalid seller session state");
      }),
      Effect.provide(Layer.mergeAll(NodeServices.layer, systemFor(dir))),
    );
  });

  it.effect("rejects out-of-range DevTools ports", () => {
    const dir = sellerStateFixture('{"port":0,"schemaVersion":1}\n');

    return readSellerBrowserState().pipe(
      Effect.flip,
      Effect.map((error) => {
        assert.instanceOf(error, SellerPortalProtocolError);
        assert.strictEqual(error.details, "invalid seller browser port: 0");
      }),
      Effect.provide(Layer.mergeAll(NodeServices.layer, systemFor(dir))),
    );
  });

  it.effect("rejects fractional DevTools ports", () => {
    const dir = sellerStateFixture('{"port":9222.5,"schemaVersion":1}\n');

    return readSellerBrowserState().pipe(
      Effect.flip,
      Effect.map((error) => {
        assert.instanceOf(error, SellerPortalProtocolError);
        assert.strictEqual(error.details, "invalid seller browser port: 9222.5");
      }),
      Effect.provide(Layer.mergeAll(NodeServices.layer, systemFor(dir))),
    );
  });

  it.effect("returns the stored DevTools port", () => {
    const dir = sellerStateFixture('{"port":9222,"schemaVersion":1}\n');

    return readSellerBrowserState().pipe(
      Effect.map((state) => {
        assert.strictEqual(state.port, 9222);
        assert.strictEqual(state.schemaVersion, 1);
      }),
      Effect.provide(Layer.mergeAll(NodeServices.layer, systemFor(dir))),
    );
  });
});

describe("waitForDevToolsPort", () => {
  it("resolves once the port file names a live DevTools endpoint", async () => {
    const dir = tempDir("taizn-devtools-port-");

    const server = createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ Browser: "Fixture/1.0" }));
    });

    try {
      await new Promise<void>((resolve, reject) => {
        server.listen(0, "127.0.0.1");
        server.once("listening", () => resolve());
        server.once("error", reject);
      });
      const address = server.address();

      if (!address || Predicate.isString(address)) {
        throw new Error("Expected TCP HTTP test server address.");
      }

      const portPath = join(dir, "DevToolsActivePort");
      writeFileSync(portPath, `${address.port}\n/devtools/browser/fixture\n`);

      const port = await Effect.runPromise(
        waitForDevToolsPort(portPath).pipe(Effect.provide(NodeServices.layer)),
      );

      assert.strictEqual(port, address.port);
    } finally {
      server.close();
    }
  });
});
