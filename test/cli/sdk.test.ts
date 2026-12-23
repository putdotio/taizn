import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { assert, describe, it } from "@effect/vitest";
import { runTaiznInProcess, spawnTaizn, tempDir } from "../support/cli.js";

describe("taizn cli", () => {
  it("dry-runs SDK install and refuses an incomplete Tizen Studio", async () => {
    const root = tempDir("taizn-sdk-install-");
    const home = join(root, "home");
    mkdirSync(home);
    const plan = await runTaiznInProcess(["sdk", "install", "--dry-run"], root, { HOME: home });

    assert.strictEqual(plan.status, 0, plan.stderr);
    const parsed = JSON.parse(plan.stdout);
    assert.strictEqual(parsed.studioDir, join(home, "tizen-studio"));
    assert.isFalse(parsed.studioInstalled);
    assert.match(parsed.installer.url, /\/tizen-sdk_10\.0\/web-cli_Tizen_SDK_10\.0_\w+-64\.bin$/);

    mkdirSync(join(home, "tizen-studio"));
    const blocked = await runTaiznInProcess(["sdk", "install", "--dry-run"], root, { HOME: home });

    assert.strictEqual(blocked.status, 1);
    assert.include(blocked.stderr, "its package manager is missing");

    for (const studioDir of [join(root, "outside-home"), join(home, "tizen studio")]) {
      const rejected = await runTaiznInProcess(
        ["sdk", "install", "--dry-run", "--studio-dir", studioDir],
        root,
        { HOME: home },
      );

      assert.strictEqual(rejected.status, 1);
      assert.include(rejected.stderr, "Samsung's installer needs a path inside");
    }

    const armLinux = await runTaiznInProcess(
      ["sdk", "install", "--dry-run"],
      root,
      { HOME: home },
      { canRunX86_64: false, platform: "linux" },
    );

    assert.strictEqual(armLinux.status, 1);
    assert.include(armLinux.stderr, "supports macOS and x86_64 Linux only");
  });

  it("backs up Tizen certificates privately without replacing existing outputs", async () => {
    const root = tempDir("taizn-sdk-backup-");
    const home = join(root, "home");
    mkdirSync(join(home, "SamsungCertificate"), { recursive: true });
    writeFileSync(join(home, "SamsungCertificate", "fixture.txt"), "fixture certificate");
    mkdirSync(join(home, "tizen-studio-data", "keystore", "author"), { recursive: true });
    writeFileSync(join(home, "tizen-studio-data", "keystore", "author", "author.p12"), "author");
    const output = join(root, "backup.tar.gz");
    const backup = () => runTaiznInProcess(["sdk", "backup", output], root, { HOME: home });

    const plan = await runTaiznInProcess(["sdk", "backup", "--dry-run", output], root, {
      HOME: home,
    });

    assert.strictEqual(plan.status, 0, plan.stderr);
    assert.isFalse(existsSync(output));
    const nested = join(home, "SamsungCertificate", "backup.tar.gz");
    const inside = await runTaiznInProcess(["sdk", "backup", nested], root, { HOME: home });
    assert.strictEqual(inside.status, 1);
    assert.include(inside.stderr, "output must be outside the archived");
    assert.isFalse(existsSync(nested));
    symlinkSync(join(home, "SamsungCertificate"), join(root, "linked"));

    const throughLink = await runTaiznInProcess(
      ["sdk", "backup", join(root, "linked", "backup.tar.gz")],
      root,
      { HOME: home },
    );

    assert.strictEqual(throughLink.status, 1);
    assert.include(throughLink.stderr, "output must be outside the archived");
    assert.deepStrictEqual(readdirSync(join(home, "SamsungCertificate")), ["fixture.txt"]);

    const windows = await runTaiznInProcess(
      ["sdk", "backup", output],
      root,
      { HOME: home },
      { platform: "win32" },
    );

    assert.strictEqual(windows.status, 1);
    assert.isFalse(existsSync(output));

    const created = await backup();
    assert.strictEqual(created.status, 0, created.stderr);
    assert.strictEqual(statSync(output).mode & 0o777, 0o600);

    const content = spawnSync("tar", ["-xOzf", output, "SamsungCertificate/fixture.txt"], {
      encoding: "utf8",
    });

    assert.strictEqual(content.status, 0, content.stderr);
    assert.strictEqual(content.stdout, "fixture certificate");

    const keystore = spawnSync(
      "tar",
      ["-xOzf", output, "tizen-studio-data/keystore/author/author.p12"],
      { encoding: "utf8" },
    );

    assert.strictEqual(keystore.stdout, "author", keystore.stderr);

    const original = readFileSync(output);
    const repeated = await backup();
    assert.strictEqual(repeated.status, 1);
    assert.include(repeated.stderr, "Refusing to replace existing archive");
    assert.deepStrictEqual(readFileSync(output), original);

    rmSync(output);
    const target = join(root, "existing.txt");
    writeFileSync(target, "retain me");
    symlinkSync(target, output);
    assert.strictEqual((await backup()).status, 1);
    assert.strictEqual(readFileSync(target, "utf8"), "retain me");
    assert.isFalse(readdirSync(root).some((name) => name.startsWith(".taizn-sdk-backup.")));

    const linkedHome = join(root, "linked-home");
    mkdirSync(linkedHome);
    symlinkSync(join(home, "SamsungCertificate"), join(linkedHome, "SamsungCertificate"));

    const linkedRoot = await runTaiznInProcess(
      ["sdk", "backup", join(root, "linked-root.tar.gz")],
      root,
      { HOME: linkedHome },
    );

    assert.strictEqual(linkedRoot.status, 1);
    assert.include(linkedRoot.stderr, "is a symlink");
    assert.isFalse(existsSync(join(root, "linked-root.tar.gz")));
  });

  it("does not publish a partial SDK backup after tar fails", async () => {
    const root = tempDir("taizn-sdk-backup-fail-");
    const home = join(root, "home");
    const bin = join(root, "bin");
    mkdirSync(join(home, "SamsungCertificate"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(join(bin, "tar"), '#!/bin/sh\nprintf partial > "$4"\nexit 1\n', { mode: 0o700 });
    const output = join(root, "backup.tar.gz");

    const result = await runTaiznInProcess(["sdk", "backup", output], root, {
      HOME: home,
      PATH: bin,
    });

    assert.strictEqual(result.status, 1);
    assert.isFalse(existsSync(output));
    assert.isFalse(readdirSync(root).some((name) => name.startsWith(".taizn-sdk-backup.")));
  });

  it("restores SDK backups into home and rejects foreign archive entries", async () => {
    const root = tempDir("taizn-sdk-restore-");
    const source = join(root, "source");
    const home = join(root, "home");
    mkdirSync(join(source, "SamsungCertificate"), { recursive: true });
    mkdirSync(join(source, ".ssh"), { recursive: true });
    mkdirSync(home);
    writeFileSync(join(source, "SamsungCertificate", "fixture.txt"), "fixture certificate");
    writeFileSync(join(source, ".ssh", "config"), "foreign");
    const archive = join(root, "backup.tar.gz");
    const foreign = join(root, "foreign.tar.gz");
    spawnSync("tar", ["-C", source, "-czf", archive, "SamsungCertificate"]);
    spawnSync("tar", ["-C", source, "-czf", foreign, "SamsungCertificate", ".ssh"]);

    const plan = await runTaiznInProcess(["sdk", "restore", "--dry-run", "--json", archive], root, {
      HOME: home,
    });

    assert.strictEqual(plan.status, 0, plan.stderr);
    assert.deepStrictEqual(JSON.parse(plan.stdout).paths, ["SamsungCertificate"]);
    assert.isFalse(existsSync(join(home, "SamsungCertificate")));

    const rejected = await runTaiznInProcess(["sdk", "restore", foreign], root, { HOME: home });
    assert.strictEqual(rejected.status, 1);
    assert.include(rejected.stderr, "Invalid SDK archive");
    assert.isFalse(existsSync(join(home, ".ssh")));

    const outside = join(root, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(home, "SamsungCertificate"));
    const redirected = await runTaiznInProcess(["sdk", "restore", archive], root, { HOME: home });
    assert.strictEqual(redirected.status, 1);
    assert.include(redirected.stderr, "refusing to extract through symlinked");
    assert.isFalse(existsSync(join(outside, "fixture.txt")));
    rmSync(join(home, "SamsungCertificate"));
    mkdirSync(join(source, "SamsungCertificate", "author"));
    writeFileSync(join(source, "SamsungCertificate", "author", "key.p12"), "nested");
    const nestedArchive = join(root, "nested.tar.gz");
    spawnSync("tar", ["-C", source, "-czf", nestedArchive, "SamsungCertificate/author/key.p12"]);
    mkdirSync(join(home, "SamsungCertificate"));
    symlinkSync(outside, join(home, "SamsungCertificate", "author"));

    const nestedLink = await runTaiznInProcess(["sdk", "restore", nestedArchive], root, {
      HOME: home,
    });

    assert.strictEqual(nestedLink.status, 1);
    assert.include(nestedLink.stderr, "refusing to extract through symlinked");
    assert.isFalse(existsSync(join(outside, "key.p12")));
    rmSync(join(home, "SamsungCertificate"), { recursive: true });

    mkdirSync(join(home, "SamsungCertificate"));
    writeFileSync(join(home, "SamsungCertificate", "kept.txt"), "kept");
    const restored = await runTaiznInProcess(["sdk", "restore", archive], root, { HOME: home });
    assert.strictEqual(restored.status, 0, restored.stderr);
    assert.strictEqual(
      readFileSync(join(home, "SamsungCertificate", "fixture.txt"), "utf8"),
      "fixture certificate",
    );
    assert.strictEqual(readFileSync(join(home, "SamsungCertificate", "kept.txt"), "utf8"), "kept");
    assert.deepStrictEqual(readdirSync(home), ["SamsungCertificate"]);
  });

  const unsafeArchives: ReadonlyArray<{
    readonly entries: ReadonlyArray<TarEntry>;
    readonly kind: string;
    readonly leaked: string;
  }> = [
    {
      entries: [{ linkname: "secret", name: "SamsungCertificate/leak", type: "hardlink" }],
      kind: "a hard link outside the backup roots",
      leaked: "SamsungCertificate/leak",
    },
    {
      entries: [{ content: "padded", name: " SamsungCertificate/file", type: "file" }],
      kind: "a padded member name",
      leaked: " SamsungCertificate",
    },
    {
      entries: [{ name: "SamsungCertificate/pipe", type: "fifo" }],
      kind: "a FIFO",
      leaked: "SamsungCertificate/pipe",
    },
    {
      entries: [{ linkname: "/tmp", name: "SamsungCertificate/out", type: "symlink" }],
      kind: "an absolute symlink",
      leaked: "SamsungCertificate/out",
    },
    {
      entries: [{ linkname: "../secret", name: "SamsungCertificate/up", type: "symlink" }],
      kind: "a symlink leaving the backup roots",
      leaked: "SamsungCertificate/up",
    },
  ];

  for (const unsafe of unsafeArchives) {
    it(`rejects SDK archives with ${unsafe.kind}`, async () => {
      const root = tempDir("taizn-sdk-unsafe-");
      const home = join(root, "home");
      mkdirSync(home);
      writeFileSync(join(home, "secret"), "secret");
      const archive = join(root, "unsafe.tar.gz");
      writeFileSync(archive, makeTarGz(unsafe.entries));
      const result = await runTaiznInProcess(["sdk", "restore", archive], root, { HOME: home });

      assert.strictEqual(result.status, 1);
      assert.isFalse(existsSync(join(home, unsafe.leaked)));
      assert.deepStrictEqual(readdirSync(home), ["secret"]);
    });
  }

  it("restores a full backup twice and refuses to merge into an existing SDK", async () => {
    const root = tempDir("taizn-sdk-full-");
    const source = join(root, "source");
    const home = join(root, "home");

    for (const dir of ["tizen-studio/lib", "tizen-studio-data/lib"]) {
      mkdirSync(join(source, dir), { recursive: true });
      writeFileSync(join(source, dir, "libz.so.1"), "zlib");
      symlinkSync("libz.so.1", join(source, dir, "libz.so"));
    }

    mkdirSync(home);
    const archive = join(root, "full.tar.gz");

    const backup = await runTaiznInProcess(["sdk", "backup", "--full", archive], root, {
      HOME: source,
    });

    assert.strictEqual(backup.status, 0, backup.stderr);
    const restore = () => runTaiznInProcess(["sdk", "restore", archive], root, { HOME: home });

    assert.strictEqual((await restore()).status, 0);
    const again = await restore();
    assert.strictEqual(again.status, 1);
    assert.include(again.stderr, "move it aside");
    rmSync(join(home, "tizen-studio"), { recursive: true });
    const merged = await restore();
    assert.strictEqual(merged.status, 0, merged.stderr);
    assert.strictEqual(readFileSync(join(home, "tizen-studio-data/lib/libz.so"), "utf8"), "zlib");

    symlinkSync("/etc/hosts", join(source, "tizen-studio/lib/hosts"));

    const absolute = await runTaiznInProcess(
      ["sdk", "backup", "--full", join(root, "absolute.tar.gz")],
      root,
      { HOME: source },
    );

    assert.strictEqual(absolute.status, 1);
    assert.include(absolute.stderr, "points outside the backup paths");
    assert.isFalse(existsSync(join(root, "absolute.tar.gz")));
  });

  it("reports tar's error as the cause of structured SDK failures", async () => {
    const root = tempDir("taizn-sdk-cause-");
    const archive = join(root, "broken.tar.gz");
    writeFileSync(archive, "not an archive");

    const result = await runTaiznInProcess(["sdk", "restore", "--json", archive], root, {
      HOME: root,
    });

    assert.strictEqual(result.status, 1);
    const error = JSON.parse(result.stderr).error;
    assert.strictEqual(error.type, "CommandFailed");
    assert.isString(error.cause);
    assert.isNotEmpty(error.cause);
    assert.notInclude(error.message, error.cause);
  });

  it("restores in-archive relative symlinks", async () => {
    const root = tempDir("taizn-sdk-symlink-");
    const home = join(root, "home");
    mkdirSync(home);
    const archive = join(root, "linked.tar.gz");
    writeFileSync(
      archive,
      makeTarGz([
        { content: "author", name: "SamsungCertificate/author.p12", type: "file" },
        { linkname: "author.p12", name: "SamsungCertificate/current.p12", type: "symlink" },
      ]),
    );
    const result = await runTaiznInProcess(["sdk", "restore", archive], root, { HOME: home });

    assert.strictEqual(result.status, 0, result.stderr);
    assert.strictEqual(
      readFileSync(join(home, "SamsungCertificate/current.p12"), "utf8"),
      "author",
    );
  });

  it("keeps tar diagnostics out of structured SDK restore errors", () => {
    const root = tempDir("taizn-sdk-json-");
    const home = join(root, "home");
    mkdirSync(home);
    const archive = join(root, "parent.tar.gz");
    writeFileSync(
      archive,
      makeTarGz([{ content: "foreign", name: "../SamsungCertificate/file", type: "file" }]),
    );
    const result = spawnTaizn(["sdk", "restore", "--json", archive], root, { HOME: home });

    assert.strictEqual(result.status, 1);
    assert.strictEqual(JSON.parse(result.stderr).ok, false);
    assert.isFalse(existsSync(join(root, "SamsungCertificate")));
  });
});

type TarEntry = {
  readonly content?: string;
  readonly linkname?: string;
  readonly name: string;
  readonly type: "fifo" | "file" | "hardlink" | "symlink";
};

const makeTarGz = (entries: ReadonlyArray<TarEntry>) => {
  const typeFlags = { fifo: "6", file: "0", hardlink: "1", symlink: "2" } as const;
  const blocks: Array<Buffer> = [];

  for (const entry of entries) {
    const content = Buffer.from(entry.content ?? "");
    const header = Buffer.alloc(512);

    const field = (value: string, offset: number, length: number) =>
      header.write(value, offset, length, "utf8");

    const octal = (value: number, offset: number, length: number) =>
      field(`${value.toString(8).padStart(length - 1, "0")}\0`, offset, length);

    field(entry.name, 0, 100);
    octal(0o644, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(content.length, 124, 12);
    octal(0, 136, 12);
    field("        ", 148, 8);
    field(typeFlags[entry.type], 156, 1);
    field(entry.linkname ?? "", 157, 100);
    field("ustar\0", 257, 6);
    field("00", 263, 2);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    field(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8);
    blocks.push(header, content, Buffer.alloc((512 - (content.length % 512)) % 512));
  }

  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
};
