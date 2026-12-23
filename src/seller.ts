import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { isAbsolute } from "node:path";
import {
  Console,
  Context,
  Effect,
  Exit,
  FileSystem,
  flow,
  Predicate,
  Result,
  Schedule,
  Schema,
} from "effect";
import WebSocket from "ws";
import type { TaiznEnv } from "./env.js";
import {
  FileSystemFailure,
  SellerAuthenticationRequired,
  SellerBrowserConnectionFailed,
  SellerBrowserNotFound,
  SellerPortalDrift,
  SellerPortalProtocolError,
  SellerSessionNotFound,
} from "./errors.js";
import { emitResult, readJsonFile, writeJsonArtifact } from "./io.js";
import { baseChildEnv, getPaths, TaiznSystem } from "./runtime.js";

const SELLER_APPLICATIONS_URL = "https://seller.samsungapps.com/tv/tizen-application";
const SELLER_LOGIN_URL = "https://seller.samsungapps.com/tv/";

export const SellerTimeoutMs = Context.Reference<number>("taizn/SellerTimeoutMs", {
  defaultValue: () => 10_000,
});

class SellerApplication extends Schema.Class<SellerApplication, { readonly brand: unique symbol }>(
  "SellerApplication",
)({
  name: Schema.NonEmptyString,
  sellerAppId: Schema.NonEmptyString,
  status: Schema.NonEmptyString,
  type: Schema.NonEmptyString,
  updatedAt: Schema.optionalKey(Schema.NonEmptyString),
}) {}

class SellerApplicationsResult extends Schema.Class<
  SellerApplicationsResult,
  { readonly brand: unique symbol }
>("SellerApplicationsResult")({
  applications: Schema.Array(SellerApplication),
  schemaVersion: Schema.Literal(1),
}) {}

class SellerBrowserState extends Schema.Class<
  SellerBrowserState,
  { readonly brand: unique symbol }
>("SellerBrowserState")({
  port: Schema.Finite,
  schemaVersion: Schema.Literal(1),
}) {}

class CdpTarget extends Schema.Class<CdpTarget, { readonly brand: unique symbol }>("CdpTarget")({
  id: Schema.String,
  type: Schema.String,
  url: Schema.String,
  webSocketDebuggerUrl: Schema.optionalKey(Schema.String),
}) {}

class CdpError extends Schema.Class<CdpError, { readonly brand: unique symbol }>("CdpError")({
  code: Schema.Finite,
  message: Schema.String,
}) {}

class CdpMessage extends Schema.Class<CdpMessage, { readonly brand: unique symbol }>("CdpMessage")({
  error: Schema.optionalKey(CdpError),
  id: Schema.optionalKey(Schema.Finite),
  result: Schema.optionalKey(Schema.Unknown),
}) {}

class SellerExtraction extends Schema.Class<SellerExtraction, { readonly brand: unique symbol }>(
  "SellerExtraction",
)({
  applications: Schema.optionalKey(Schema.Array(SellerApplication)),
  details: Schema.optionalKey(Schema.String),
  state: Schema.Literals(["loading", "ready", "signedOut", "drift"]),
}) {}

class CdpSellerEvaluation extends Schema.Class<
  CdpSellerEvaluation,
  { readonly brand: unique symbol }
>("CdpSellerEvaluation")({
  result: Schema.Struct({ value: SellerExtraction }),
}) {}

type CdpParams = Readonly<Record<string, string | boolean>>;

type SellerOutputOptions = {
  readonly artifact?: string;
  readonly fields?: string;
  readonly json?: boolean;
};

type SellerLoginOptions = {
  readonly dryRun?: boolean;
  readonly json?: boolean;
};

export const loginSeller = Effect.fn("loginSeller")(function* (
  env: TaiznEnv,
  options: SellerLoginOptions = {},
) {
  const paths = yield* getPaths();
  const system = yield* TaiznSystem;
  const platform = yield* system.platform;
  const browser = yield* resolveSellerBrowser(env);
  const args = sellerBrowserArgs(paths.sellerProfileDir);

  const result = {
    browser,
    browserProfile: paths.sellerProfileDir,
    dryRun: options.dryRun ?? false,
    sessionState: paths.sellerStatePath,
    storesCredentials: false,
    url: SELLER_LOGIN_URL,
  };

  if (options.dryRun) {
    yield* printLoginResult(result, options.json);

    return;
  }

  const fs = yield* FileSystem.FileSystem;
  yield* fs
    .makeDirectory(paths.sellerProfileDir, { recursive: true })
    .pipe(
      Effect.mapError((cause) =>
        FileSystemFailure.make({ cause, operation: "mkdir", path: paths.sellerProfileDir }),
      ),
    );
  const childEnv = yield* baseChildEnv();
  let stateWritten = false;
  yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => launchBrowser(browser, args, platform, childEnv),
      catch: (cause) => SellerBrowserConnectionFailed.make({ cause, target: browser }),
    }),
    (child) =>
      Effect.gen(function* () {
        const port = yield* waitForDevToolsPort(paths.sellerDevToolsPortPath);
        yield* writeJsonArtifact(
          paths.sellerStatePath,
          SellerBrowserState.make({ port, schemaVersion: 1 }),
        );
        stateWritten = true;
        yield* printLoginResult(result, options.json);
        child.unref();
      }),
    (child, exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : Effect.gen(function* () {
            const stateCleanup = yield* (
              stateWritten
                ? fs.remove(paths.sellerStatePath, { force: true }).pipe(
                    Effect.mapError((cause) =>
                      FileSystemFailure.make({
                        cause,
                        operation: "remove",
                        path: paths.sellerStatePath,
                      }),
                    ),
                  )
                : Effect.void
            ).pipe(Effect.result);

            const browserCleanup = yield* Effect.tryPromise({
              try: () => stopBrowser(child, platform),
              catch: (cause) => SellerBrowserConnectionFailed.make({ cause, target: browser }),
            }).pipe(Effect.result);

            if (Result.isFailure(stateCleanup)) {
              return yield* stateCleanup.failure;
            }

            if (Result.isFailure(browserCleanup)) {
              return yield* browserCleanup.failure;
            }
          }),
  );
});

export const listSellerApplications = Effect.fn("listSellerApplications")(function* (
  options: SellerOutputOptions = {},
) {
  const state = yield* readSellerBrowserState();
  const target = `http://127.0.0.1:${state.port}`;

  const result = yield* readSellerApplications(target);

  yield* emitResult(result, options, {
    lines: ({ applications }) =>
      applications.length === 0
        ? ["Seller Office applications: none"]
        : applications.map(
            (application) =>
              `${application.name} (${application.sellerAppId}) — ${application.status}${application.updatedAt ? ` — ${application.updatedAt}` : ""}`,
          ),
  });
});

const resolveSellerBrowser = Effect.fn("resolveSellerBrowser")(function* (env: TaiznEnv) {
  const system = yield* TaiznSystem;
  const browser = env.sellerBrowser ?? defaultSellerBrowser(yield* system.platform);

  if (!isAbsolute(browser)) {
    return browser;
  }

  const fs = yield* FileSystem.FileSystem;

  const exists = yield* fs
    .exists(browser)
    .pipe(
      Effect.mapError((cause) =>
        FileSystemFailure.make({ cause, operation: "exists", path: browser }),
      ),
    );

  if (!exists) {
    return yield* SellerBrowserNotFound.make({ path: browser });
  }

  return browser;
});

export const defaultSellerBrowser = (platform: NodeJS.Platform) => {
  if (platform === "darwin") {
    return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  }

  if (platform === "win32") {
    return String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`;
  }

  return "google-chrome";
};

export const sellerBrowserArgs = (profileDir: string) => [
  `--user-data-dir=${profileDir}`,
  "--remote-debugging-address=127.0.0.1",
  "--remote-debugging-port=0",
  "--no-first-run",
  "--no-default-browser-check",
  SELLER_LOGIN_URL,
];

const launchBrowser = (
  browser: string,
  args: ReadonlyArray<string>,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
) =>
  new Promise<ChildProcess>((resolve, reject) => {
    const child = spawn(browser, args, {
      detached: platform !== "win32",
      env,
      stdio: "ignore",
    });

    child.once("error", reject);
    child.once("spawn", () => {
      resolve(child);
    });
  });

const browserTreeExists = (pid: number) => {
  try {
    process.kill(-pid, 0);

    return true;
  } catch (error) {
    if (Predicate.hasProperty(error, "code") && error.code === "ESRCH") {
      return false;
    }

    throw error;
  }
};

const waitForBrowserTreeExit = async (pid: number, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;

  while (browserTreeExists(pid)) {
    if (Date.now() >= deadline) {
      return false;
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }

  return true;
};

const stopBrowser = async (child: ChildProcess, platform: NodeJS.Platform) => {
  if (child.pid === undefined) {
    return;
  }

  if (platform === "win32") {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });

    const code = await new Promise<number | null>((resolve, reject) => {
      killer.once("error", reject);
      killer.once("exit", resolve);
    });

    if (code !== 0) {
      throw new Error(`Seller Office browser tree ${child.pid} was not verified.`);
    }

    return;
  }

  const pid = child.pid;

  if (!browserTreeExists(pid)) {
    return;
  }

  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch (error) {
      if (!Predicate.hasProperty(error, "code") || error.code !== "ESRCH") {
        throw error;
      }
    }
  };

  signal("SIGTERM");

  if (await waitForBrowserTreeExit(child.pid, 2000)) {
    return;
  }

  signal("SIGKILL");

  if (!(await waitForBrowserTreeExit(child.pid, 2000))) {
    throw new Error(`Seller Office browser ${child.pid} did not stop.`);
  }
};

export const waitForDevToolsPort = Effect.fn("waitForDevToolsPort")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;

  for (let attempt = 0; attempt < 100; attempt += 1) {
    const exists = yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false));

    if (exists) {
      const source = yield* fs
        .readFileString(path)
        .pipe(
          Effect.mapError((cause) => FileSystemFailure.make({ cause, operation: "read", path })),
        );

      const port = Number(source.split(/\r?\n/u)[0]);

      if (Number.isInteger(port) && port > 0 && port <= 65_535) {
        const available = yield* Effect.tryPromise({
          try: async () => {
            const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
              signal: AbortSignal.timeout(500),
            });

            return response.ok;
          },
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => false));

        if (available) {
          return port;
        }
      }
    }

    yield* Effect.sleep("100 millis");
  }

  return yield* SellerBrowserConnectionFailed.make({
    cause: new Error("DevToolsActivePort was not created"),
    target: path,
  });
});

export const readSellerBrowserState = Effect.fn("readSellerBrowserState")(function* () {
  const paths = yield* getPaths();
  const fs = yield* FileSystem.FileSystem;

  const exists = yield* fs
    .exists(paths.sellerStatePath)
    .pipe(
      Effect.mapError((cause) =>
        FileSystemFailure.make({ cause, operation: "exists", path: paths.sellerStatePath }),
      ),
    );

  if (!exists) {
    return yield* SellerSessionNotFound.make({ path: paths.sellerStatePath });
  }

  const json = yield* readJsonFile(paths.sellerStatePath);

  const state = yield* Schema.decodeUnknownEffect(SellerBrowserState)(json, { errors: "all" }).pipe(
    Effect.mapError((error) =>
      SellerPortalProtocolError.make({ details: `invalid seller session state: ${error.message}` }),
    ),
  );

  if (!Number.isInteger(state.port) || state.port < 1 || state.port > 65_535) {
    return yield* SellerPortalProtocolError.make({
      details: `invalid seller browser port: ${state.port}`,
    });
  }

  return state;
});

class SellerApplicationsLoading extends Schema.TaggedError<
  SellerApplicationsLoading,
  { readonly brand: unique symbol }
>()("SellerApplicationsLoading", {}) {}

class SellerEvaluationFailed extends Schema.TaggedError<
  SellerEvaluationFailed,
  { readonly brand: unique symbol }
>()("SellerEvaluationFailed", {
  error: Schema.Union([SellerBrowserConnectionFailed, SellerPortalProtocolError]),
}) {}

const readSellerApplications = Effect.fn("readSellerApplications")(function* (target: string) {
  const page = yield* findBrowserPage(target);

  if (!page.webSocketDebuggerUrl) {
    return yield* SellerPortalProtocolError.make({ details: "browser page has no debugger URL" });
  }

  const debuggerUrl = page.webSocketDebuggerUrl;

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const cdp = yield* openCdp(debuggerUrl, target);

      yield* cdp.send("Page.navigate", { url: SELLER_APPLICATIONS_URL });
      yield* Effect.sleep("200 millis");

      const evaluateApplications = cdp
        .send("Runtime.evaluate", {
          expression: SELLER_APPLICATIONS_EXPRESSION,
          returnByValue: true,
        })
        .pipe(
          Effect.mapError((error) => SellerEvaluationFailed.make({ error })),
          Effect.flatMap(decodeSellerExtraction),
          Effect.flatMap(sellerApplicationsFromExtraction),
        );

      return yield* evaluateApplications.pipe(
        Effect.retry({
          schedule: Schedule.spaced("200 millis"),
          times: 49,
          while: (error) =>
            Predicate.isTagged(error, "SellerApplicationsLoading") ||
            Predicate.isTagged(error, "SellerEvaluationFailed"),
        }),
        Effect.catchTags({
          SellerApplicationsLoading: () =>
            Effect.fail(
              SellerPortalDrift.make({ details: "application list did not become ready" }),
            ),
          SellerEvaluationFailed: ({ error }) => Effect.fail(error),
        }),
      );
    }),
  );
});

const sellerApplicationsFromExtraction = (
  extraction: SellerExtraction,
): Effect.Effect<
  SellerApplicationsResult,
  SellerApplicationsLoading | SellerAuthenticationRequired | SellerPortalDrift
> => {
  switch (extraction.state) {
    case "signedOut": {
      return Effect.fail(SellerAuthenticationRequired.make({}));
    }

    case "drift": {
      return Effect.fail(
        SellerPortalDrift.make({
          details: extraction.details ?? "application list did not match the expected contract",
        }),
      );
    }

    case "ready": {
      return Effect.succeed(
        SellerApplicationsResult.make({
          applications: extraction.applications ?? [],
          schemaVersion: 1,
        }),
      );
    }

    case "loading": {
      return Effect.fail(SellerApplicationsLoading.make({}));
    }
  }
};

const findBrowserPage = Effect.fn("findBrowserPage")(function* (target: string) {
  const timeoutMs = yield* SellerTimeoutMs;

  const connectionFailed = (cause: unknown) =>
    SellerBrowserConnectionFailed.make({ cause, target });

  const response = yield* Effect.tryPromise({
    try: () => fetch(`${target}/json/list`, { signal: AbortSignal.timeout(timeoutMs) }),
    catch: connectionFailed,
  });

  if (!response.ok) {
    return yield* connectionFailed(new Error(`DevTools HTTP ${response.status}`));
  }

  const body = yield* Effect.tryPromise({
    try: () => response.text(),
    catch: connectionFailed,
  });

  const targets = yield* decodeCdpTargets(body).pipe(Effect.mapError(connectionFailed));

  const pages = targets.filter((candidate) => candidate.type === "page");

  const page =
    pages.find((candidate) => candidate.url.includes("seller.samsungapps.com/tv")) ?? pages[0];

  if (!page) {
    return yield* SellerPortalProtocolError.make({ details: "browser has no page target" });
  }

  return page;
});

export const decodeSellerExtraction = flow(
  Schema.decodeUnknownEffect(CdpSellerEvaluation),
  Effect.map((evaluated) => evaluated.result.value),
  Effect.mapError((cause) =>
    SellerPortalProtocolError.make({ cause, details: "invalid sanitized application result" }),
  ),
);

const decodeCdpTargets = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(CdpTarget)));

const decodeCdpMessage = Schema.decodeUnknownResult(Schema.fromJsonString(CdpMessage));

const openCdp = Effect.fn("openCdp")(function* (url: string, target: string) {
  const timeoutMs = yield* SellerTimeoutMs;

  const connectionFailed = (cause: unknown) =>
    SellerBrowserConnectionFailed.make({ cause, target });

  let socketError: Error | undefined;

  const socket = yield* Effect.acquireRelease(
    Effect.try({
      try: () => new WebSocket(url, { handshakeTimeout: timeoutMs }),
      catch: connectionFailed,
    }).pipe(
      Effect.flatMap((socket) =>
        Effect.callback<WebSocket, SellerBrowserConnectionFailed>((resume) => {
          const onOpen = () => {
            socket.off("error", onError);
            socket.on("error", (cause) => {
              socketError = cause;
            });
            resume(Effect.succeed(socket));
          };

          const onError = (cause: Error) => {
            socket.off("open", onOpen);
            resume(Effect.fail(connectionFailed(cause)));
          };

          socket.once("open", onOpen);
          socket.once("error", onError);

          return Effect.sync(() => {
            socket.off("open", onOpen);
            socket.terminate();
          });
        }).pipe(Effect.interruptible),
      ),
    ),
    (socket) => Effect.sync(() => socket.close()),
  );

  let nextId = 1;

  const send = (method: string, params: CdpParams) =>
    Effect.suspend(() => {
      const id = nextId;
      nextId += 1;

      return Effect.callback<unknown, SellerBrowserConnectionFailed | SellerPortalProtocolError>(
        (resume) => {
          const settle = (
            result: Effect.Effect<
              unknown,
              SellerBrowserConnectionFailed | SellerPortalProtocolError
            >,
          ) => {
            socket.off("message", onMessage);
            socket.off("close", onClose);
            resume(result);
          };

          const onMessage = (data: WebSocket.RawData) => {
            const decoded = decodeCdpMessage(data.toString());

            if (Result.isFailure(decoded)) {
              settle(
                Effect.fail(
                  SellerPortalProtocolError.make({ details: "invalid DevTools response" }),
                ),
              );

              return;
            }

            const message = decoded.success;

            if (message.id !== id) {
              return;
            }

            settle(
              message.error
                ? Effect.fail(
                    SellerPortalProtocolError.make({
                      details: `${method}: ${message.error.message}`,
                    }),
                  )
                : Effect.succeed(message.result),
            );
          };

          const onClose = () => {
            settle(
              Effect.fail(
                connectionFailed(new Error("DevTools websocket closed", { cause: socketError })),
              ),
            );
          };

          socket.on("message", onMessage);
          socket.once("close", onClose);
          socket.send(JSON.stringify({ id, method, params }), (cause) => {
            if (cause) {
              settle(Effect.fail(connectionFailed(cause)));
            }
          });

          return Effect.sync(() => {
            socket.off("message", onMessage);
            socket.off("close", onClose);
          });
        },
      ).pipe(
        Effect.timeoutOrElse({
          duration: timeoutMs,
          orElse: () =>
            Effect.fail(
              SellerPortalProtocolError.make({
                cause: new Error(`DevTools request ${id} did not receive a response`),
                details: `${method} request ${id} timed out after ${timeoutMs}ms`,
              }),
            ),
        }),
      );
    });

  return { send };
});

const printLoginResult = Effect.fn("printLoginResult")(function* (
  result: {
    readonly browser: string;
    readonly browserProfile: string;
    readonly dryRun: boolean;
    readonly sessionState: string;
    readonly storesCredentials: boolean;
    readonly url: string;
  },
  json: boolean | undefined,
) {
  if (json) {
    yield* Console.log(JSON.stringify(result));

    return;
  }

  if (result.dryRun) {
    yield* Console.log(`Seller Office login browser: ${result.browser}`);
    yield* Console.log(`Seller Office browser profile: ${result.browserProfile}`);

    return;
  }

  yield* Console.log("Opened Seller Office in a dedicated local Chrome profile.");
  yield* Console.log(
    "Complete Samsung login in the visible browser, then run `taizn seller apps list`.",
  );
});

export const SELLER_APPLICATIONS_EXPRESSION = String.raw`(() => {
  if (location.pathname.includes("/login")) {
    return { state: "signedOut" };
  }

  if (location.pathname !== "/tv/tizen-application") {
    return { state: "loading" };
  }

  const cards = Array.from(document.querySelectorAll(".appThumb"));
  const headingPresent = Array.from(document.querySelectorAll("h1")).some(
    (heading) => heading.textContent?.trim() === "Applications",
  );

  if (!headingPresent) {
    return { state: "loading" };
  }

  const applications = cards.map((card) => {
    const identity = Array.from(card.querySelectorAll(".appInfo span"))
      .map((element) => element.textContent?.trim() ?? "")
      .filter(Boolean);
    const statusFields = Array.from(card.querySelectorAll(".appStatus span"))
      .map((element) => element.textContent?.trim() ?? "")
      .filter((value) => value !== "" && value !== "|");
    const status = statusFields.find((value) => !/^\d{4}-\d{2}-\d{2}$/.test(value)) ?? "";
    const updatedAt = statusFields.find((value) => /^\d{4}-\d{2}-\d{2}$/.test(value));

    return {
      name: identity[0] ?? "",
      sellerAppId: identity[1] ?? "",
      status,
      type: card.querySelector(".appType")?.textContent?.trim() ?? "",
      ...(updatedAt ? { updatedAt } : {}),
    };
  });

  if (
    applications.some(
      (application) =>
        application.name === "" ||
        application.sellerAppId === "" ||
        application.status === "" ||
        application.type === "",
    )
  ) {
    return { details: "application card fields are missing", state: "drift" };
  }

  return { applications, state: "ready" };
})()`;
