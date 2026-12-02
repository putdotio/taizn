import { Effect, Schema } from "effect";
import { InvalidEnvironment } from "./errors.js";
import { TaiznSystem } from "./runtime.js";

const RawTaiznEnv = Schema.Struct({
  certPassword: Schema.optional(Schema.RedactedFromValue(Schema.String)),
  distPassword: Schema.optional(Schema.RedactedFromValue(Schema.String)),
  sdb: Schema.optional(Schema.String),
  sellerBrowser: Schema.optional(Schema.String),
  target: Schema.optional(Schema.String),
  tizenCli: Schema.optional(Schema.String),
  tvHost: Schema.optional(Schema.String),
  tvInfoPort: Schema.optional(Schema.String),
  tvName: Schema.optional(Schema.String),
  tvPort: Schema.optional(Schema.String),
  tvProtocol: Schema.optional(Schema.Literals(["ws", "wss"])),
  tvTimeoutMs: Schema.optional(Schema.String),
  tvToken: Schema.optional(Schema.RedactedFromValue(Schema.String)),
  variant: Schema.optional(Schema.Literals(["development", "production"])),
});

export class TaiznEnv extends Schema.Class<TaiznEnv, { readonly brand: unique symbol }>("TaiznEnv")(
  {
    certPassword: Schema.optional(Schema.Redacted(Schema.String)),
    distPassword: Schema.optional(Schema.Redacted(Schema.String)),
    sdb: Schema.optional(Schema.String),
    sellerBrowser: Schema.optional(Schema.String),
    target: Schema.optional(Schema.String),
    tizenCli: Schema.optional(Schema.String),
    tvHost: Schema.optional(Schema.String),
    tvInfoPort: Schema.optional(Schema.Finite),
    tvName: Schema.optional(Schema.String),
    tvPort: Schema.optional(Schema.Finite),
    tvProtocol: Schema.optional(Schema.Literals(["ws", "wss"])),
    tvTimeoutMs: Schema.optional(Schema.Finite),
    tvToken: Schema.optional(Schema.Redacted(Schema.String)),
    variant: Schema.Literals(["development", "production"]),
  },
) {}

export const loadEnv = Effect.fn("loadEnv")(function* () {
  const system = yield* TaiznSystem;
  const env = yield* system.env;

  const raw = yield* Schema.decodeUnknownEffect(RawTaiznEnv)(
    {
      certPassword: nonEmpty(env.TAIZN_CERT_PASSWORD),
      distPassword: nonEmpty(env.TAIZN_DIST_PASSWORD),
      sdb: nonEmpty(env.TAIZN_SDB),
      sellerBrowser: nonEmpty(env.TAIZN_SELLER_BROWSER),
      target: nonEmpty(env.TAIZN_TARGET),
      tizenCli: nonEmpty(env.TAIZN_TIZEN_CLI),
      tvHost: nonEmpty(env.TAIZN_TV_HOST),
      tvInfoPort: nonEmpty(env.TAIZN_TV_INFO_PORT),
      tvName: nonEmpty(env.TAIZN_TV_NAME),
      tvPort: nonEmpty(env.TAIZN_TV_PORT),
      tvProtocol: nonEmpty(env.TAIZN_TV_PROTOCOL),
      tvTimeoutMs: nonEmpty(env.TAIZN_TV_TIMEOUT_MS),
      tvToken: nonEmpty(env.TAIZN_TV_TOKEN),
      variant: nonEmpty(env.TAIZN_VARIANT),
    },
    { errors: "all" },
  ).pipe(Effect.mapError((error) => new InvalidEnvironment({ details: error.message })));

  const tvInfoPort = raw.tvInfoPort
    ? yield* parsePort(raw.tvInfoPort, "TAIZN_TV_INFO_PORT")
    : undefined;

  const tvPort = raw.tvPort ? yield* parseTvPort(raw.tvPort) : undefined;

  const tvTimeoutMs = raw.tvTimeoutMs
    ? yield* parsePositiveInteger(raw.tvTimeoutMs, "TAIZN_TV_TIMEOUT_MS")
    : undefined;

  return TaiznEnv.make({
    ...raw,
    tvInfoPort,
    tvPort,
    tvTimeoutMs,
    variant: raw.variant ?? "development",
  });
});

const nonEmpty = (value: string | undefined) => (value === "" ? undefined : value);

const parseTvPort = Effect.fn("parseTvPort")(function* (value: string) {
  return yield* parsePort(value, "TAIZN_TV_PORT");
});

const parsePort = Effect.fn("parsePort")(function* (value: string, variable: string) {
  const port = Number(value);

  if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return yield* new InvalidEnvironment({
      details: `${variable} must be an integer between 1 and 65535. Received: ${value}`,
    });
  }

  return port;
});

const parsePositiveInteger = Effect.fn("parsePositiveInteger")(function* (
  value: string,
  variable: string,
) {
  const parsed = Number(value);

  if (!/^\d+$/.test(value) || !Number.isInteger(parsed) || parsed < 1) {
    return yield* new InvalidEnvironment({
      details: `${variable} must be a positive integer. Received: ${value}`,
    });
  }

  return parsed;
});
