import { Predicate, Schema } from "effect";

export class ConfigNotFound extends Schema.TaggedError<
  ConfigNotFound,
  { readonly brand: unique symbol }
>()("ConfigNotFound", {
  path: Schema.String,
}) {
  override get message(): string {
    return `Config file not found: ${this.path}`;
  }
}

export class InvalidConfig extends Schema.TaggedError<
  InvalidConfig,
  { readonly brand: unique symbol }
>()("InvalidConfig", {
  details: Schema.String,
}) {
  override get message(): string {
    return `Invalid taizn.json:\n${this.details}`;
  }
}

export class InvalidEnvironment extends Schema.TaggedError<
  InvalidEnvironment,
  { readonly brand: unique symbol }
>()("InvalidEnvironment", {
  details: Schema.String,
}) {
  override get message(): string {
    return `Invalid TAIZN environment:\n${this.details}`;
  }
}

export class InvalidJson extends Schema.TaggedError<
  InvalidJson,
  { readonly brand: unique symbol }
>()("InvalidJson", {
  file: Schema.String,
  details: Schema.String,
}) {
  override get message(): string {
    return `Invalid ${this.file}: ${this.details}`;
  }
}

export class InvalidInput extends Schema.TaggedError<
  InvalidInput,
  { readonly brand: unique symbol }
>()("InvalidInput", {
  label: Schema.String,
  details: Schema.String,
}) {
  override get message(): string {
    return `Invalid ${this.label}: ${this.details}`;
  }
}

export class MissingFile extends Schema.TaggedError<
  MissingFile,
  { readonly brand: unique symbol }
>()("MissingFile", {
  label: Schema.String,
  path: Schema.String,
}) {
  override get message(): string {
    return `${this.label} not found: ${this.path}`;
  }
}

export class FileSystemFailure extends Schema.TaggedError<
  FileSystemFailure,
  { readonly brand: unique symbol }
>()("FileSystemFailure", {
  operation: Schema.String,
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `File system ${this.operation} failed for ${this.path}`;
  }
}

export class CommandFailed extends Schema.TaggedError<
  CommandFailed,
  { readonly brand: unique symbol }
>()("CommandFailed", {
  command: Schema.String,
  args: Schema.Array(Schema.String),
  cause: Schema.optional(Schema.Defect()),
  exitCode: Schema.optional(Schema.Finite),
  signal: Schema.optional(Schema.String),
  stderr: Schema.optional(Schema.String),
}) {
  get summary(): string {
    return `Command failed: ${this.command} ${this.args.join(" ")}`;
  }

  get detail(): string | undefined {
    const status =
      this.signal === undefined
        ? this.exitCode === undefined
          ? undefined
          : `exit code ${this.exitCode}`
        : `killed by ${this.signal}`;

    const lines = [this.stderr ?? causeMessage(this.cause), status].filter(Boolean);

    return lines.length > 0 ? lines.join("\n") : undefined;
  }

  override get message(): string {
    const detail = this.detail;

    return `${this.summary}${detail ? `\n${detail}` : ""}`;
  }
}

const causeMessage = (cause: unknown) =>
  cause instanceof Error ? cause.message : cause === undefined ? undefined : String(cause);

export class RosettaRequired extends Schema.TaggedError<
  RosettaRequired,
  { readonly brand: unique symbol }
>()("RosettaRequired", {
  label: Schema.String,
  path: Schema.String,
}) {
  override get message(): string {
    return `${this.label} at ${this.path} is an x86_64 binary and this Apple Silicon Mac has no Rosetta 2. Install it with: softwareupdate --install-rosetta --agree-to-license`;
  }
}

export class CommandTimeout extends Schema.TaggedError<
  CommandTimeout,
  { readonly brand: unique symbol }
>()("CommandTimeout", {
  command: Schema.String,
  args: Schema.Array(Schema.String),
  timeoutMs: Schema.Finite,
}) {
  override get message(): string {
    return `Command timed out after ${this.timeoutMs} ms: ${this.command} ${this.args.join(" ")}`;
  }
}

export class ApplicationNotFound extends Schema.TaggedError<
  ApplicationNotFound,
  { readonly brand: unique symbol }
>()("ApplicationNotFound", {
  query: Schema.String,
}) {
  override get message(): string {
    return `No installed Tizen application matched "${this.query}".`;
  }
}

export class MultipleApplicationsMatched extends Schema.TaggedError<
  MultipleApplicationsMatched,
  { readonly brand: unique symbol }
>()("MultipleApplicationsMatched", {
  matches: Schema.Array(Schema.String),
  query: Schema.String,
}) {
  override get message(): string {
    return `Multiple installed Tizen applications matched "${this.query}": ${this.matches.join(", ")}. Use the application ID.`;
  }
}

export class PackageNotProduced extends Schema.TaggedError<
  PackageNotProduced,
  { readonly brand: unique symbol }
>()("PackageNotProduced", {
  outputDir: Schema.String,
}) {
  override get message(): string {
    return `No .wgt package was produced in ${this.outputDir}`;
  }
}

export class MissingPassword extends Schema.TaggedError<
  MissingPassword,
  { readonly brand: unique symbol }
>()("MissingPassword", {
  variable: Schema.String,
  action: Schema.String,
}) {
  override get message(): string {
    return `${this.variable} is required to ${this.action}.`;
  }
}

export class SecretReadInterrupted extends Schema.TaggedError<
  SecretReadInterrupted,
  { readonly brand: unique symbol }
>()("SecretReadInterrupted", {
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return "Secret prompt interrupted.";
  }
}

export class MultipleTargetsConnected extends Schema.TaggedError<
  MultipleTargetsConnected,
  { readonly brand: unique symbol }
>()("MultipleTargetsConnected", {
  targets: Schema.Array(Schema.String),
}) {
  override get message(): string {
    return `Multiple Tizen targets are connected: ${this.targets.join(", ")}. Set TAIZN_TARGET explicitly.`;
  }
}

export class MissingTizenTarget extends Schema.TaggedError<
  MissingTizenTarget,
  { readonly brand: unique symbol }
>()("MissingTizenTarget", {}) {
  override get message(): string {
    return "No Tizen target is connected. Set TAIZN_TARGET or connect exactly one device.";
  }
}

export class MissingTvRemoteHost extends Schema.TaggedError<
  MissingTvRemoteHost,
  { readonly brand: unique symbol }
>()("MissingTvRemoteHost", {}) {
  override get message(): string {
    return "Samsung TV host is required. Set TAIZN_TV_HOST or TAIZN_TARGET.";
  }
}

export class MissingTvRemoteToken extends Schema.TaggedError<
  MissingTvRemoteToken,
  { readonly brand: unique symbol }
>()("MissingTvRemoteToken", {}) {
  override get message(): string {
    return "Samsung TV remote token is required. Run `taizn tv pair` or set TAIZN_TV_TOKEN.";
  }
}

export class TvRemoteConnectionFailed extends Schema.TaggedError<
  TvRemoteConnectionFailed,
  { readonly brand: unique symbol }
>()("TvRemoteConnectionFailed", {
  cause: Schema.Defect(),
  target: Schema.String,
}) {
  override get message(): string {
    return `Samsung TV remote connection failed: ${this.target}`;
  }
}

export class TvRemoteProtocolError extends Schema.TaggedError<
  TvRemoteProtocolError,
  { readonly brand: unique symbol }
>()("TvRemoteProtocolError", {
  details: Schema.String,
}) {
  override get message(): string {
    return `Samsung TV remote protocol error: ${this.details}`;
  }
}

export class TvRemoteTimeout extends Schema.TaggedError<
  TvRemoteTimeout,
  { readonly brand: unique symbol }
>()("TvRemoteTimeout", {
  target: Schema.String,
}) {
  override get message(): string {
    return `Timed out waiting for Samsung TV remote response: ${this.target}`;
  }
}

export class TvRemoteUnauthorized extends Schema.TaggedError<
  TvRemoteUnauthorized,
  { readonly brand: unique symbol }
>()("TvRemoteUnauthorized", {
  target: Schema.String,
}) {
  override get message(): string {
    return `Samsung TV denied remote control access: ${this.target}`;
  }
}

export class UnsupportedPlatform extends Schema.TaggedError<
  UnsupportedPlatform,
  { readonly brand: unique symbol }
>()("UnsupportedPlatform", {
  operation: Schema.String,
  platform: Schema.String,
  supported: Schema.String,
}) {
  override get message(): string {
    return `${this.operation} supports ${this.supported} only. Received platform: ${this.platform}`;
  }
}

export class TizenStudioIncomplete extends Schema.TaggedError<
  TizenStudioIncomplete,
  { readonly brand: unique symbol }
>()("TizenStudioIncomplete", {
  path: Schema.String,
}) {
  override get message(): string {
    return `Tizen Studio exists at ${this.path} but its package manager is missing. Move or remove that directory, then rerun \`taizn sdk install\`.`;
  }
}

export class NothingToArchive extends Schema.TaggedError<
  NothingToArchive,
  { readonly brand: unique symbol }
>()("NothingToArchive", {
  home: Schema.String,
  mode: Schema.String,
}) {
  override get message(): string {
    return `No Tizen ${this.mode} paths found in ${this.home}; nothing to archive.`;
  }
}

export class ArchiveExists extends Schema.TaggedError<
  ArchiveExists,
  { readonly brand: unique symbol }
>()("ArchiveExists", {
  path: Schema.String,
}) {
  override get message(): string {
    return `Refusing to replace existing archive: ${this.path}`;
  }
}

export class SellerBrowserNotFound extends Schema.TaggedError<
  SellerBrowserNotFound,
  { readonly brand: unique symbol }
>()("SellerBrowserNotFound", {
  path: Schema.String,
}) {
  override get message(): string {
    return `Seller Office browser not found: ${this.path}. Set TAIZN_SELLER_BROWSER explicitly.`;
  }
}

export class SellerSessionNotFound extends Schema.TaggedError<
  SellerSessionNotFound,
  { readonly brand: unique symbol }
>()("SellerSessionNotFound", {
  path: Schema.String,
}) {
  override get message(): string {
    return `Seller Office browser session not found: ${this.path}. Run \`taizn seller login\` first.`;
  }
}

export class SellerBrowserConnectionFailed extends Schema.TaggedError<
  SellerBrowserConnectionFailed,
  { readonly brand: unique symbol }
>()("SellerBrowserConnectionFailed", {
  cause: Schema.Unknown,
  target: Schema.String,
}) {
  override get message(): string {
    return `Seller Office browser connection failed: ${this.target}. Run \`taizn seller login\` again.`;
  }
}

export class SellerAuthenticationRequired extends Schema.TaggedError<
  SellerAuthenticationRequired,
  { readonly brand: unique symbol }
>()("SellerAuthenticationRequired", {}) {
  override get message(): string {
    return "Seller Office is signed out. Run `taizn seller login` and finish Samsung login in the visible browser.";
  }
}

export class SellerPortalDrift extends Schema.TaggedError<
  SellerPortalDrift,
  { readonly brand: unique symbol }
>()("SellerPortalDrift", {
  details: Schema.String,
}) {
  override get message(): string {
    return `Seller Office portal layout changed: ${this.details}`;
  }
}

export class SellerPortalProtocolError extends Schema.TaggedError<
  SellerPortalProtocolError,
  { readonly brand: unique symbol }
>()("SellerPortalProtocolError", {
  cause: Schema.optionalKey(Schema.Defect()),
  details: Schema.String,
}) {
  override get message(): string {
    return `Seller Office browser protocol failed: ${this.details}`;
  }
}

export type TaiznError =
  | ApplicationNotFound
  | ArchiveExists
  | CommandFailed
  | CommandTimeout
  | ConfigNotFound
  | FileSystemFailure
  | InvalidConfig
  | InvalidEnvironment
  | InvalidInput
  | InvalidJson
  | MissingFile
  | MissingPassword
  | MissingTizenTarget
  | MissingTvRemoteHost
  | MissingTvRemoteToken
  | MultipleApplicationsMatched
  | MultipleTargetsConnected
  | NothingToArchive
  | PackageNotProduced
  | RosettaRequired
  | SecretReadInterrupted
  | SellerAuthenticationRequired
  | SellerBrowserConnectionFailed
  | SellerBrowserNotFound
  | SellerPortalDrift
  | SellerPortalProtocolError
  | SellerSessionNotFound
  | TizenStudioIncomplete
  | TvRemoteConnectionFailed
  | TvRemoteProtocolError
  | TvRemoteTimeout
  | TvRemoteUnauthorized
  | UnsupportedPlatform;

export const renderError = (error: TaiznError) => error.message;

export const renderErrorJson = (error: TaiznError) =>
  JSON.stringify({
    error: {
      cause: Predicate.isTagged(error, "CommandFailed") ? error.detail : undefined,
      message: Predicate.isTagged(error, "CommandFailed") ? error.summary : error.message,
      type: error._tag,
    },
    ok: false,
  });
