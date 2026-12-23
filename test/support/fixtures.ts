import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, it } from "@effect/vitest";
import { runTaiznInProcess, tempDir } from "./cli.js";

export const createPackageFixture = () => {
  const dir = tempDir("taizn-package-config-");

  mkdirSync(join(dir, "platforms/tizen/icons"), { recursive: true });

  writeFileSync(
    join(dir, "build.mjs"),
    `
      import { mkdirSync, writeFileSync } from "node:fs";
      mkdirSync("dist/css", { recursive: true });
      mkdirSync("dist/js", { recursive: true });
      writeFileSync("dist/css/main.css", "body {}");
      writeFileSync("dist/css/main.css.map", "{}");
      writeFileSync("dist/js/main.js", "console.log('dev')");
      writeFileSync("dist/js/main.js.map", "{}");
      writeFileSync("dist/index.html", '<html><head><link href="/css/main.css" rel="stylesheet"><script defer src="/js/main.js"></script></head><body></body></html>');
    `,
  );

  writeFileSync(
    join(dir, "fake-tizen.mjs"),
    `#!/usr/bin/env node
      import { mkdirSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      if (process.argv[2] === "run") {
        writeFileSync("run-args.json", JSON.stringify(process.argv.slice(2)));
        process.exit(0);
      }
      const output = process.argv[process.argv.indexOf("-o") + 1];
      mkdirSync(output, { recursive: true });
      writeFileSync(join(output, "signed.wgt"), "signed");
    `,
  );
  chmodSync(join(dir, "fake-tizen.mjs"), 0o755);
  writeFakeSdb(dir);

  writeFileSync(
    join(dir, "platforms/tizen/config.xml"),
    '<widget><tizen:application id="Old.app" package="Old"/><name>Old</name></widget>',
  );
  writeFileSync(join(dir, "platforms/tizen/icons/dev.png"), "dev");
  writeFileSync(join(dir, "platforms/tizen/icon.png"), "prod");
  writeFileSync(
    join(dir, "platforms/tizen/hosted.html"),
    '<html><head><link href="https://example.com/assets/main.css" rel="stylesheet"><script src="$WEBAPIS/webapis/webapis.js"></script><script defer src="https://example.com/assets/main.js"></script></head><body></body></html>',
  );
  writeFileSync(
    join(dir, "taizn.json"),
    JSON.stringify(
      {
        build: {
          command: [process.execPath, "build.mjs"],
          output: "dist",
          requiredFiles: ["css/main.css", "js/main.js"],
        },
        signing: {
          certificateDir: ".taizn/certificates",
          profile: "test-profile",
        },
        widget: {
          configXml: "platforms/tizen/config.xml",
          excludeFiles: ["css/main.css.map"],
          indexHtml: "dist/index.html",
          injectWebapis: true,
          rewriteAssetUrls: true,
          variants: {
            development: {
              applicationId: "ExampleDev.app",
              bundleName: "example-dev",
              icon: "platforms/tizen/icons/dev.png",
              name: "Example Dev",
              packageId: "ExampleDev",
            },
            production: {
              applicationId: "Example.app",
              bundleName: "example",
              excludeFiles: ["js/main.js.map"],
              icon: "platforms/tizen/icon.png",
              indexHtml: "platforms/tizen/hosted.html",
              injectWebapis: false,
              name: "Example",
              packageId: "Example",
              rewriteAssetUrls: false,
            },
          },
        },
      },
      null,
      2,
    ),
  );

  return dir;
};

export const createToolingFixture = () => {
  const dir = tempDir("taizn-tooling-config-");
  writeFakeSdb(dir);
  writeFakeTizen(dir);

  return dir;
};

const writeFakeSdb = (dir: string) => {
  writeFileSync(
    join(dir, "fake-sdb.mjs"),
    `#!/usr/bin/env node
      const args = process.argv.slice(2);
      if (args[0] === "devices") {
        console.log("List of devices attached");
        console.log("127.0.0.1:26101\\tdevice\\tExampleTV");
        process.exit(0);
      }
      if (args[0] === "connect") {
        console.log(args[1] + " is already connected");
        process.exit(0);
      }
      if (args[0] === "-s" && args[2] === "shell" && args[3] === "0" && args[4] === "applist") {
        console.log("\\tApplication List for user 5001");
        console.log("\\t Name \\t AppID ");
        console.log("\\t=================================================");
        console.log("\\t'Example App'\\t 'Example.app'");
        console.log("\\t'Other App'\\t 'Other.app'");
        process.exit(0);
      }
      if (args[0] === "-s" && args[2] === "dlog" && args[3] === "-d") {
        console.log("I/Example: launched");
        console.log("I/Other: idle");
        process.exit(0);
      }
      if (args[0] === "-s" && args[2] === "dlog") {
        console.log("I/Example: streamed");
        setInterval(() => console.log("I/Other: streamed"), 5);
        await new Promise(() => {});
      }
      process.exit(0);
    `,
  );
  chmodSync(join(dir, "fake-sdb.mjs"), 0o755);
};

const writeFakeTizen = (dir: string) => {
  writeFileSync(
    join(dir, "fake-tizen.mjs"),
    `#!/usr/bin/env node
      console.log(["fake-tizen", ...process.argv.slice(2)].join(" "));
      process.exit(0);
    `,
  );
  chmodSync(join(dir, "fake-tizen.mjs"), 0o755);
};

export const waitForFile = async (path: string) => {
  const deadline = Date.now() + 2000;

  while (Date.now() < deadline) {
    const content = existsSync(path) ? readFileSync(path, "utf8") : "";

    if (content !== "") {
      return content;
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }

  throw new Error(`Timed out waiting for ${path}`);
};

export const itReapsHungCommand = (scenario: {
  readonly args: Array<string>;
  readonly stage: string;
  readonly tool: "sdb" | "tizen";
}) => {
  it(`times out a hung ${scenario.stage} subprocess and reaps it`, async () => {
    const dir = createToolingFixture();
    const command = join(dir, `fake-${scenario.tool}.mjs`);
    const pidPath = join(dir, "child.pid");
    const original = readFileSync(command, "utf8").replace(/^#![^\n]*\n/u, "");
    writeFileSync(
      command,
      `#!/usr/bin/env node
      import { writeFileSync } from "node:fs";
      if (process.argv.includes(${JSON.stringify(scenario.stage)})) {
        process.on("SIGTERM", () => {});
        writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
        setInterval(() => {}, 1000);
        await new Promise(() => {});
      }
      ${original}
    `,
    );

    const resultPromise = runTaiznInProcess(
      scenario.args,
      dir,
      {
        TAIZN_SDB: join(dir, "fake-sdb.mjs"),
        TAIZN_TIZEN_CLI: join(dir, "fake-tizen.mjs"),
        TAIZN_TARGET: "127.0.0.1:26101",
      },
      { commandTimeoutMs: 500 },
    );

    let pid: number | undefined;
    let guard: ReturnType<typeof setTimeout> | undefined;

    try {
      pid = Number(await waitForFile(pidPath));

      const result = await Promise.race([
        resultPromise,
        new Promise<never>((_, reject) => {
          guard = setTimeout(() => reject(new Error("command failed to terminate")), 3000);
        }),
      ]);

      assert.strictEqual(result.status, 1);
      assert.include(result.stderr, "Command timed out after 500 ms");
      assert.include(result.stderr, scenario.stage);

      if (scenario.args.includes("--json")) {
        const failure: unknown = JSON.parse(result.stderr);
        assert.nestedPropertyVal(failure, "error.type", "CommandTimeout");
      }

      assert.throws(() => process.kill(pid ?? 0, 0));
    } finally {
      clearTimeout(guard);

      if (pid !== undefined) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }

      await resultPromise;
    }
  });
};
