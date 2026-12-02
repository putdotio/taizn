import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { Console, Effect, FileSystem, Predicate, Schema } from "effect";
import { FileSystemFailure, InvalidInput, InvalidJson } from "./errors.js";
import { getPaths } from "./runtime.js";

export type JsonOutputOptions = {
  readonly fields?: string;
};

export type ResultOutputOptions = JsonOutputOptions & {
  readonly artifact?: string;
  readonly json?: boolean;
};

export type TextOutput<A> = {
  readonly artifactLabel?: string;
  readonly lines: (result: A) => ReadonlyArray<string>;
};

export const readJsonFile = Effect.fn("readJsonFile")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;

  const source = yield* fs
    .readFileString(path)
    .pipe(Effect.mapError((cause) => new FileSystemFailure({ cause, operation: "read", path })));

  return yield* parseJson(source, path);
});

export const parseJson = Effect.fn("parseJson")(function* (source: string, file: string) {
  return yield* Effect.try({
    try: () => {
      const parsed: unknown = JSON.parse(source);

      return parsed;
    },
    catch: (cause) => new InvalidJson({ details: causeToMessage(cause), file }),
  });
});

const resolveOutputPath = Effect.fn("resolveOutputPath")(function* (requestedPath: string) {
  const paths = yield* getPaths();

  const resolved = isAbsolute(requestedPath)
    ? resolve(requestedPath)
    : resolve(paths.appDir, requestedPath);

  const rel = relative(paths.appDir, resolved);

  if (rel === "" || escapesDirectory(rel)) {
    return yield* new InvalidInput({
      details: `output path must stay inside the app directory. Received: ${requestedPath}`,
      label: "output path",
    });
  }

  const fs = yield* FileSystem.FileSystem;

  const root = yield* fs
    .realPath(paths.appDir)
    .pipe(
      Effect.mapError(
        (cause) => new FileSystemFailure({ cause, operation: "realpath", path: paths.appDir }),
      ),
    );

  let physical = root;

  for (const segment of rel.split(sep)) {
    const candidate = resolve(physical, segment);

    const canonical = yield* fs.realPath(candidate).pipe(
      Effect.catchReason(
        "PlatformError",
        "NotFound",
        () => Effect.undefined,
        (_reason, error) =>
          Effect.fail(
            new FileSystemFailure({ cause: error, operation: "realpath", path: candidate }),
          ),
      ),
    );

    if (canonical === undefined) {
      // SAFETY: realpath also reports NotFound for a dangling link; never write through one.
      const link = yield* fs.readLink(candidate).pipe(
        Effect.catchReason(
          "PlatformError",
          "NotFound",
          () => Effect.undefined,
          (_reason, error) =>
            Effect.fail(
              new FileSystemFailure({ cause: error, operation: "readlink", path: candidate }),
            ),
        ),
      );

      if (link !== undefined) {
        return yield* new InvalidInput({
          details: `output path must stay inside the app directory; dangling links are not allowed. Received: ${requestedPath}`,
          label: "output path",
        });
      }
    }

    physical = canonical ?? candidate;

    if (escapesDirectory(relative(root, physical))) {
      return yield* new InvalidInput({
        details: `output path must stay inside the app directory. Received: ${requestedPath}`,
        label: "output path",
      });
    }
  }

  if (physical === root) {
    return yield* new InvalidInput({
      details: `output path must name a file inside the app directory. Received: ${requestedPath}`,
      label: "output path",
    });
  }

  return physical;
});

const escapesDirectory = (path: string) =>
  path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);

export const writeJsonArtifact = Effect.fn("writeJsonArtifact")(function* <A>(
  requestedPath: string,
  value: A,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* resolveOutputPath(requestedPath);

  yield* fs
    .makeDirectory(dirname(path), { recursive: true })
    .pipe(Effect.mapError((cause) => new FileSystemFailure({ cause, operation: "mkdir", path })));
  yield* fs
    .writeFileString(path, `${JSON.stringify(value, null, 2)}\n`)
    .pipe(Effect.mapError((cause) => new FileSystemFailure({ cause, operation: "write", path })));

  return path;
});

export const emitResult = Effect.fn("emitResult")(function* <A>(
  result: A,
  options: ResultOutputOptions,
  text: TextOutput<A>,
) {
  if (options.artifact) {
    yield* writeJsonArtifact(options.artifact, result);
  }

  if (options.json) {
    yield* Console.log(yield* jsonForOutput(result, { fields: options.fields }));

    return;
  }

  for (const line of text.lines(result)) {
    yield* Console.log(line);
  }

  if (options.artifact && text.artifactLabel) {
    yield* Console.log(`${text.artifactLabel}: ${options.artifact}`);
  }
});

type JsonSelection = { [key: string]: Schema.Json };

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));

const jsonForOutput = Effect.fn("jsonForOutput")(function* <A>(
  value: A,
  options: JsonOutputOptions = {},
) {
  const fieldPaths = yield* parseFields(options.fields);

  if (fieldPaths.length === 0) {
    return JSON.stringify(value);
  }

  const json = yield* decodeJson(JSON.stringify(value)).pipe(Effect.orDie);
  const selected: JsonSelection = {};
  const branches = new Map<string, JsonSelection>([["", selected]]);

  for (const fieldPath of fieldPaths) {
    const segments = fieldPath.split(".");
    const fieldValue = readPath(json, segments);

    if (fieldValue !== undefined) {
      setPath(branches, segments, fieldValue);
    }
  }

  return JSON.stringify(selected);
});

export const validateAgentResourceInput = Effect.fn("validateAgentResourceInput")(function* (
  label: string,
  value: string,
) {
  if (hasControlCharacter(value)) {
    return yield* new InvalidInput({
      details: "control characters are not allowed",
      label,
    });
  }

  if (value.includes("?") || value.includes("#")) {
    return yield* new InvalidInput({
      details: "embedded query strings and fragments are not allowed",
      label,
    });
  }

  if (value.split(/[\\/]+/u).includes("..") || /%2e/iu.test(value)) {
    return yield* new InvalidInput({
      details: "path traversal segments are not allowed",
      label,
    });
  }

  return value;
});

const parseFields = Effect.fn("parseFields")(function* (fields: string | undefined) {
  if (!fields) {
    return [];
  }

  const parsed = fields
    .split(",")
    .map((field) => field.trim())
    .filter(Boolean);

  for (const field of parsed) {
    yield* validateAgentResourceInput("field mask", field);
  }

  return parsed;
});

const readPath = (source: Schema.Json, segments: ReadonlyArray<string>) => {
  let current: Schema.Json | undefined = source;

  for (const segment of segments) {
    if (
      current === undefined ||
      current === null ||
      Predicate.isString(current) ||
      Predicate.isNumber(current) ||
      Predicate.isBoolean(current)
    ) {
      return undefined;
    }

    const entries: ReadonlyArray<[string, Schema.Json]> = Object.entries(current);
    current =
      segment === "length" && Array.isArray(current)
        ? entries.length
        : entries.find(([key]) => key === segment)?.[1];
  }

  return current;
};

const setPath = (
  branches: Map<string, JsonSelection>,
  segments: ReadonlyArray<string>,
  value: Schema.Json,
) => {
  const leaf = segments.at(-1) ?? "";
  let path = "";
  let current = branches.get("") ?? {};

  for (const segment of segments.slice(0, -1)) {
    const parentPath = path;
    path = parentPath ? `${parentPath}.${segment}` : segment;
    const existing = branches.get(path);

    if (existing) {
      current = existing;
    } else if (Object.hasOwn(current, segment)) {
      return;
    } else {
      const next: JsonSelection = {};
      current[segment] = next;
      branches.set(path, next);
      current = next;
    }
  }

  current[leaf] = value;
  branches.delete(path ? `${path}.${leaf}` : leaf);
};

const causeToMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const hasControlCharacter = (value: string) => {
  for (const character of value) {
    const codePoint = character.codePointAt(0);

    if (codePoint !== undefined && (codePoint < 32 || codePoint === 127)) {
      return true;
    }
  }

  return false;
};
