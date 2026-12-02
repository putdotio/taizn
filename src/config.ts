import { Effect, FileSystem, Schema } from "effect";
import { ConfigNotFound, FileSystemFailure, InvalidConfig } from "./errors.js";
import { parseJson } from "./io.js";
import { getPaths } from "./runtime.js";

export class TizenVariant extends Schema.Class<TizenVariant, { readonly brand: unique symbol }>(
  "TizenVariant",
)({
  applicationId: Schema.NonEmptyString,
  bundleName: Schema.NonEmptyString,
  excludeFiles: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  icon: Schema.NonEmptyString,
  indexHtml: Schema.optional(Schema.NonEmptyString),
  injectWebapis: Schema.optional(Schema.Boolean),
  name: Schema.NonEmptyString,
  packageId: Schema.NonEmptyString,
  rewriteAssetUrls: Schema.optional(Schema.Boolean),
}) {}

class BuildConfig extends Schema.Class<BuildConfig, { readonly brand: unique symbol }>(
  "BuildConfig",
)({
  command: Schema.NonEmptyArray(Schema.NonEmptyString),
  output: Schema.NonEmptyString,
  requiredFiles: Schema.optional(Schema.Array(Schema.NonEmptyString)),
}) {}

class SigningConfig extends Schema.Class<SigningConfig, { readonly brand: unique symbol }>(
  "SigningConfig",
)({
  certificateDir: Schema.NonEmptyString,
  profile: Schema.NonEmptyString,
}) {}

class WidgetVariants extends Schema.Class<WidgetVariants, { readonly brand: unique symbol }>(
  "WidgetVariants",
)({
  development: TizenVariant,
  production: TizenVariant,
}) {}

class WidgetConfig extends Schema.Class<WidgetConfig, { readonly brand: unique symbol }>(
  "WidgetConfig",
)({
  configXml: Schema.NonEmptyString,
  excludeFiles: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  indexHtml: Schema.NonEmptyString,
  injectWebapis: Schema.optional(Schema.Boolean),
  rewriteAssetUrls: Schema.optional(Schema.Boolean),
  variants: WidgetVariants,
}) {}

export class TizenConfig extends Schema.Class<TizenConfig, { readonly brand: unique symbol }>(
  "TizenConfig",
)({
  build: BuildConfig,
  signing: SigningConfig,
  widget: WidgetConfig,
}) {}

export const loadConfig = Effect.fn("loadConfig")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* getPaths();

  const exists = yield* fs
    .exists(paths.configPath)
    .pipe(
      Effect.mapError(
        (cause) => new FileSystemFailure({ cause, operation: "exists", path: paths.configPath }),
      ),
    );

  if (!exists) {
    return yield* new ConfigNotFound({ path: paths.configPath });
  }

  const source = yield* fs
    .readFileString(paths.configPath)
    .pipe(
      Effect.mapError(
        (cause) => new FileSystemFailure({ cause, operation: "read", path: paths.configPath }),
      ),
    );

  return yield* decodeConfig(source);
});

const decodeConfig = Effect.fn("decodeConfig")(function* (source: string) {
  const json = yield* parseJson(source, "taizn.json");

  return yield* Schema.decodeUnknownEffect(TizenConfig)(json, { errors: "all" }).pipe(
    Effect.mapError((error) => new InvalidConfig({ details: error.message })),
  );
});
