import { spawnSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { matchesGlob, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

describe("desktop release workflow", () => {
  it("generates a Linux launcher and MIME registration for project files", async () => {
    const manifest = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, "../../desktop/package.json"),
        "utf8",
      ),
    );
    const { LinuxTargetHelper } = createRequire(import.meta.url)(
      "app-builder-lib/out/targets/LinuxTargetHelper",
    );
    const directory = mkdtempSync(resolve(tmpdir(), "carvd-mime-test-"));
    try {
      const helper = new LinuxTargetHelper({
        config: manifest.build,
        platformSpecificBuildOptions: manifest.build.linux,
        fileAssociations: manifest.build.fileAssociations,
        executableName: manifest.build.linux.executableName,
        info: { metadata: manifest },
        appInfo: {
          productName: manifest.build.productName,
          sanitizedProductName: manifest.build.productName,
          description: manifest.description,
        },
        getTempFile: async () => resolve(directory, "project.xml"),
      });
      const desktop = await helper.computeDesktopEntry(manifest.build.linux);
      expect(desktop).toContain('Exec="/opt/Carvd Studio/carvd-studio" %U');
      expect(desktop).toContain("StartupWMClass=carvd-studio");
      expect(desktop).toContain("MimeType=application/x-carvd-studio-project;");
      const mime = await helper.mimeTypeFiles;
      expect(mime).not.toBeNull();
      const xml = readFileSync(mime, "utf8");
      expect(xml).toContain('type="application/x-carvd-studio-project"');
      expect(xml).toContain('pattern="*.carvd"');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    // Loading the real packaging toolchain can exceed the default 5s on cold CI workers.
  }, 30_000);

  it("includes the compiled output parent and every runtime entry in the package", () => {
    const desktopRoot = resolve(import.meta.dirname, "../../desktop");
    const manifest = JSON.parse(
      readFileSync(resolve(desktopRoot, "package.json"), "utf8"),
    );
    const { FileMatcher } = createRequire(import.meta.url)(
      "app-builder-lib/out/fileMatcher",
    );
    const matcher = new FileMatcher(
      desktopRoot,
      resolve(desktopRoot, ".packaging-test"),
      (value: string) => value,
      ["!build{,/**/*}", "!dist{,/**/*}", ...manifest.build.files],
    );
    const filter = matcher.createFilter();
    const directory = statSync(desktopRoot);
    const file = statSync(resolve(desktopRoot, "package.json"));
    for (const path of [
      "out",
      "out/main",
      "out/preload",
      "out/renderer",
      "out/renderer/branding",
    ]) {
      expect(filter(resolve(desktopRoot, path), directory), path).toBe(true);
    }
    for (const path of [
      manifest.main,
      "out/preload/index.js",
      "out/renderer/index.html",
      "out/renderer/branding/CarvdStudio-Horizontal.svg",
    ]) {
      expect(filter(resolve(desktopRoot, path), file), path).toBe(true);
    }
    expect(filter(resolve(desktopRoot, "src/main/index.ts"), file)).toBe(false);
  });

  it("packages both Apple Silicon and Intel macOS artifacts", () => {
    const workflow = readFileSync(
      resolve(import.meta.dirname, "../../../.github/workflows/release.yml"),
      "utf8",
    );

    expect(workflow).toContain(
      "npx --no-install electron-builder --mac --arm64 --x64 --publish never",
    );
  });

  it.each(["release.yml", "test.yml"])(
    "%s packages with the installed lockfile toolchain",
    (filename) => {
      const workflow = readFileSync(
        resolve(import.meta.dirname, `../../../.github/workflows/${filename}`),
        "utf8",
      );
      const packagingCommands = workflow.match(
        /npx[^\n]*electron-builder[^\n]*/g,
      );
      expect(workflow).not.toContain("prepare:runtime-deps");
      expect(workflow).not.toContain("delete pkg.workspaces");
      expect(workflow).toContain("npm ci");
      expect(packagingCommands?.length).toBeGreaterThan(0);
      for (const command of packagingCommands ?? []) {
        expect(command).toMatch(/^npx --no-install electron-builder --/);
        expect(command).not.toMatch(/electron-builder@/);
        expect(command).toContain("--publish never");
      }
    },
  );
});

describe("release publication gates", () => {
  const require = createRequire(import.meta.url);
  const { load } = require("js-yaml");
  const readWorkflow = (name: string) =>
    load(
      readFileSync(
        resolve(import.meta.dirname, `../../../.github/workflows/${name}.yml`),
        "utf8",
      ),
    );
  const release = readWorkflow("release");
  const tests = readWorkflow("test");
  const credentials = release.jobs["release-credentials"].steps[0];

  it("requires the full reusable test workflow and credential checks before any tag or release", () => {
    expect(tests.on).toHaveProperty("workflow_call");
    expect(release.jobs.validate.uses).toBe("./.github/workflows/test.yml");
    expect(release.jobs.validate.with.profile).toBe("release");
    expect(release.jobs.validate.secrets).toBe("inherit");
    expect(release.jobs.prepare.needs).toEqual([
      "validate",
      "release-credentials",
    ]);
    expect(release.jobs.build.needs).toBe("prepare");
    expect(release.jobs["create-release"].needs).toEqual(["prepare", "build"]);
    for (const job of [
      "unit-tests",
      "desktop-pr-e2e",
      "desktop-release-e2e",
      "desktop-release-macos-e2e",
      "desktop-release-macos-gate",
      "linux-package",
      "lint",
      "website-tests",
      "website-e2e",
    ]) {
      expect(tests.jobs).toHaveProperty(job);
      expect(tests.jobs[job]["continue-on-error"]).not.toBe(true);
      expect(tests.jobs["pr-gate"].needs).toContain(job);
    }
    expect(release.on.push.branches).toEqual(["main"]);
    expect(release.on).toHaveProperty("workflow_dispatch");
  });

  it.each(["workflow_call", "workflow_dispatch"])(
    "%s defaults to six Linux desktop PR shards",
    (trigger) => {
      expect(tests.on[trigger].inputs.desktop_shards).toMatchObject({
        type: "number",
        default: 6,
      });
    },
  );

  it("runs each Linux PR shard through its own desktop licensing fixture", () => {
    const job = tests.jobs["desktop-pr-e2e"];
    expect(job.if).toBe(
      "needs.changes.outputs.profile == 'pr' && needs.changes.outputs.desktop == 'true'",
    );
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job["timeout-minutes"]).toBe(8);
    expect(job.strategy.matrix).toEqual({
      shard: "${{ fromJSON(needs.changes.outputs.shard_indices) }}",
    });
    const steps = job.steps as {
      uses?: string;
      run?: string;
      env?: Record<string, string>;
    }[];
    expect(
      steps.some((step) => step.uses?.startsWith("actions/download-artifact@")),
    ).toBe(false);
    const prepare = steps.find((step) =>
      step.run?.includes("playwright install-deps chromium"),
    );
    expect(prepare?.run).toContain(
      "timeout 90 npx --no-install playwright install-deps chromium",
    );
    expect(prepare?.run).toContain(
      "Proceeding with hosted-runner dependencies",
    );
    const shard = steps.find((step) =>
      step.run?.includes("npm run test:e2e:shard"),
    );
    expect(shard?.run).toContain('--weighted-shard="$SHARD/$COUNT"');
    expect(shard?.env).toMatchObject({
      PLAYWRIGHT_BLOB_OUTPUT_NAME: "report-${{ matrix.shard }}.zip",
      SHARD: "${{ matrix.shard }}",
      COUNT: "${{ strategy.job-total }}",
    });
    const manifest = require("../../desktop/package.json");
    expect(manifest.scripts["test:e2e:shard"]).toMatch(
      /^node scripts\/test-license-flow\.cjs(?: |$)/,
    );
  });

  it.each(["website-e2e", "website-commerce-privacy"])(
    "bounds Playwright OS dependency setup for %s without skipping Chromium installation",
    (jobName) => {
      const steps = tests.jobs[jobName].steps as { run?: string }[];
      const install = steps.find((step) =>
        step.run?.includes("playwright install-deps chromium"),
      );
      expect(install?.run).toContain(
        "timeout 90 npx playwright install-deps chromium",
      );
      expect(install?.run).toContain(
        "Proceeding with hosted-runner dependencies",
      );
      expect(install?.run).toContain("npx playwright install chromium");
      expect(install?.run).not.toContain("install --with-deps chromium");
    },
  );

  it("uses the hosted PostgreSQL client before attempting a bounded fallback install", () => {
    const steps = tests.jobs["api-tests"].steps as { run?: string }[];
    const install = steps.find((step) =>
      step.run?.includes("postgresql-client"),
    );
    expect(install?.run).toContain("if ! command -v psql");
    expect(install?.run).toContain("timeout 90 bash -c");
    expect(install?.run).toContain("command -v psql");
  });

  it("keeps optional history and launch metrics separate from mandatory current-attempt evidence", () => {
    const gate = tests.jobs["pr-gate"];
    expect(gate.permissions).toEqual({ contents: "read", actions: "read" });
    const download = gate.steps.find((s: { uses?: string }) =>
      s.uses?.startsWith("actions/download-artifact@"),
    );
    expect(download).toMatchObject({
      "continue-on-error": true,
      with: {
        pattern: "desktop-metrics-*-attempt-${{ github.run_attempt }}",
        path: "${{ runner.temp }}/ci-metrics",
      },
    });
    const history = gate.steps.find((s: { run?: string }) =>
      s.run?.includes("ci-observations.mjs"),
    );
    expect(history["continue-on-error"]).toBe(true);
    const current = gate.steps.find((s: { id?: string }) => s.id === "timings");
    expect(current.name).toContain("needs.changes.outputs.workflow_revision");
    expect(current.run).toContain("/attempts/$GITHUB_RUN_ATTEMPT/jobs");
    expect(current.run).toContain("steps");
    expect(current["continue-on-error"]).not.toBe(true);
    for (const name of [
      "desktop-pr-e2e",
      "desktop-release-e2e",
      "desktop-release-macos-e2e",
    ]) {
      const metric = tests.jobs[name].steps.find(
        (s: { with?: { name?: string } }) =>
          s.with?.name?.startsWith("desktop-metrics-"),
      );
      expect(metric).toMatchObject({
        if: "always()",
        "continue-on-error": true,
      });
      expect(metric.with.path).toMatch(/electron-launches\/$/);
    }
  });

  it("runs complete Ubuntu and Windows suites plus five two-worker Intel macOS shards", () => {
    const job = tests.jobs["desktop-release-e2e"];
    expect(job.if).toBe("needs.changes.outputs.profile == 'release'");
    expect(job["runs-on"]).toBe("${{ matrix.os }}");
    expect(job.strategy.matrix).toEqual({
      os: ["ubuntu-24.04", "windows-latest"],
    });
    const runs = job.steps.filter((step: { run?: string }) =>
      step.run?.includes("npm run test:e2e"),
    );
    expect(
      runs.map((step: { if: string; run: string }) => [step.if, step.run]),
    ).toEqual([
      [
        "runner.os == 'Linux'",
        "xvfb-run --auto-servernum npm run test:e2e --workspace=@carvd/desktop",
      ],
      ["runner.os != 'Linux'", "npm run test:e2e --workspace=@carvd/desktop"],
    ]);
    const mac = tests.jobs["desktop-release-macos-e2e"];
    expect(mac.if).toBe("needs.changes.outputs.profile == 'release'");
    expect(mac["runs-on"]).toBe("macos-15-intel");
    expect(mac.strategy.matrix).toEqual({
      shard: [1, 2, 3, 4, 5],
    });
    expect(mac.name).toBe(
      "macOS E2E shard ${{ matrix.shard }} of ${{ strategy.job-total }}",
    );
    const shard = mac.steps.find(
      (step: { name?: string }) => step.name === "Run macOS desktop shard",
    );
    expect(shard.run).toContain('--weighted-macos-shard="$SHARD/$COUNT"');
    expect(shard.run).not.toContain('--weighted-shard="$SHARD/$COUNT"');
    expect(shard.run).toContain("--workers=2");
    expect(shard.run).toContain('--output="test-results/macos-shard-$SHARD"');
    expect(shard.env).toMatchObject({
      CARVD_E2E_TIMEOUT_MULTIPLIER: "4",
      SHARD: "${{ matrix.shard }}",
      COUNT: "${{ strategy.job-total }}",
    });
    const fixtureTools = mac.steps.find(
      (step: { name?: string }) =>
        step.name === "Install pinned licensing fixture tools",
    );
    expect(fixtureTools.run).toContain("embedded_postgres-18.6.3");
    expect(fixtureTools.run).toContain(
      "embedded-postgres-binaries-darwin-amd64-17.12.0",
    );
    expect(fixtureTools.run).toContain("shasum -a 256 -c");
    expect(fixtureTools.run).toContain("pgcrypto.control");
    expect(fixtureTools.run).not.toContain("brew install");
    const macArtifacts = mac.steps.filter((step: { uses?: string }) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    );
    expect(macArtifacts).toHaveLength(2);
    for (const artifact of macArtifacts) {
      expect(artifact.with.name).toContain("${{ matrix.shard }}");
    }
    expect(
      macArtifacts.map(
        (artifact: { with: { path: string } }) => artifact.with.path,
      ),
    ).toEqual([
      "packages/desktop/test-results/macos-shard-${{ matrix.shard }}/electron-launches/",
      "packages/desktop/playwright-report/",
    ]);
    const macGate = tests.jobs["desktop-release-macos-gate"];
    expect(macGate.name).toBe("E2E Tests (macos-latest)");
    expect(macGate.needs).toEqual(["changes", "desktop-release-macos-e2e"]);
    expect(macGate.if).toContain("always()");
    expect(macGate.steps[0].env.RESULT).toBe(
      "${{ needs.desktop-release-macos-e2e.result }}",
    );
    expect(macGate.steps[0].run).toContain('test "$RESULT" = success');
    expect(
      job.steps.some((step: { run?: string }) =>
        step.run?.includes("playwright install-deps"),
      ),
    ).toBe(false);
    const linuxTools = job.steps.find(
      (step: { name?: string }) =>
        step.name === "Verify hosted licensing fixture tools (Linux)",
    );
    expect(linuxTools?.run).toContain('test -x "$(pg_config --bindir)/initdb"');
    expect(linuxTools?.run).toContain("command -v openssl");
    expect(linuxTools?.run).not.toContain("apt-get");
  });

  it("retains NSIS installers and their differential blockmaps through publication", () => {
    const upload = release.jobs.build.steps.find(
      (step: { name: string }) => step.name === "Upload artifacts (Windows)",
    );
    const publication = release.jobs["create-release"].steps.find(
      (step: { name: string }) => step.name === "Create Release",
    );
    for (const filename of [
      "Carvd.Studio.Setup.1.3.0.exe",
      "Carvd.Studio.Setup.1.3.0.exe.blockmap",
      "latest.yml",
    ]) {
      for (const [patterns, prefix] of [
        [upload.with.path, "packages/desktop/dist"],
        [publication.with.files, "dist/win"],
      ]) {
        expect(
          patterns
            .trim()
            .split(/\s+/)
            .some((pattern: string) =>
              matchesGlob(`${prefix}/${filename}`, pattern),
            ),
          `${prefix}/${filename} must survive the release artifact pipeline`,
        ).toBe(true);
      }
    }
  });

  it("uses locked Lightning CSS binaries on every CI platform without reinstalling", () => {
    const lock = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, "../../../package-lock.json"),
        "utf8",
      ),
    );
    const cssPackages = Object.entries(lock.packages).filter(([name]) =>
      name.endsWith("node_modules/lightningcss"),
    );
    expect(cssPackages.length).toBeGreaterThan(0);
    for (const [name, entry] of cssPackages) {
      const css = entry as {
        version: string;
        optionalDependencies: Record<string, string>;
      };
      for (const [suffix, os, cpu] of [
        ["darwin-arm64", "darwin", "arm64"],
        ["darwin-x64", "darwin", "x64"],
        ["linux-x64-gnu", "linux", "x64"],
        ["win32-x64-msvc", "win32", "x64"],
      ]) {
        const binaryName = `lightningcss-${suffix}`;
        const binary = lock.packages[name.replace(/lightningcss$/, binaryName)];
        expect(css.optionalDependencies[binaryName]).toBe(css.version);
        expect(binary, `${name}: ${binaryName}`).toMatchObject({
          version: css.version,
          optional: true,
          os: [os],
          cpu: [cpu],
        });
        expect(binary.integrity).toMatch(/^sha512-/);
      }
    }
    for (const job of [
      "desktop-pr-e2e",
      "desktop-release-e2e",
      "desktop-release-macos-e2e",
    ]) {
      const steps = tests.jobs[job].steps;
      const setup = steps.find((step: { uses?: string }) =>
        step.uses?.startsWith("actions/setup-node@"),
      );
      expect(setup?.with["node-version-file"], job).toBe(".nvmrc");
      const commands = steps
        .map((step: { run?: string }) => step.run ?? "")
        .join("\n");
      expect(commands.match(/^npm ci$/gm), job).toHaveLength(1);
      expect(commands, job).not.toMatch(/npm\s+(?:install|i|add)\b/);
    }
  });

  const required = [
    "CSC_LINK",
    "CSC_KEY_PASSWORD",
    "APPLE_ID",
    "APPLE_ID_PASSWORD",
    "APPLE_TEAM_ID",
    "LICENSE_PRIVATE_KEY",
  ];
  it.each(required)(
    "rejects missing %s without printing supplied credential values",
    (missing) => {
      const env = Object.fromEntries(
        required.map((name) => [name, "test-sensitive-value"]),
      );
      env[missing] = "";
      const result = spawnSync("bash", ["-c", credentials.run], {
        env,
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        `Missing required release credential: ${missing}`,
      );
      expect(result.stdout + result.stderr).not.toContain(
        "test-sensitive-value",
      );
      for (const name of required)
        expect(credentials.env[name]).toBe(`\${{ secrets.${name} }}`);
    },
  );

  it("accepts a complete credential configuration without logging values", () => {
    const env = Object.fromEntries(
      required.map((name) => [name, "test-sensitive-value"]),
    );
    const result = spawnSync("bash", ["-c", credentials.run], {
      env,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toBe("");
  });

  it("requires macOS signing and strict notarization", () => {
    const step = release.jobs.build.steps.find(
      (step: { name: string }) => step.name === "Package app (macOS)",
    );
    expect(step.env.CARVD_REQUIRE_NOTARIZATION).toBe("true");
    expect(step.run).toContain("--config.forceCodeSigning=true");
  });

  it("rejects an existing tag pointing away from the validated commit", () => {
    const step = release.jobs.prepare.steps.find(
      (step: { name: string }) => step.name === "Create git tag",
    );
    const result = spawnSync(
      "bash",
      [
        "-c",
        `
      git() {
        if [ "$1" = rev-parse ]; then
          case "$2" in
            HEAD) echo validated-sha ;;
            *commit*) echo old-sha ;;
            *) echo old-sha ;;
          esac
        elif [ "$1" = push ]; then
          echo UNEXPECTED_PUSH
        fi
      }
      ${step.run.replaceAll("\${{ needs.prepare.outputs.tag }}", "v-test").replaceAll("\${{ steps.version.outputs.tag }}", "v-test")}
    `,
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "does not match the validated release commit",
    );
    expect(result.stdout).not.toContain("UNEXPECTED_PUSH");
  });

  const notarizeSource = readFileSync(
    resolve(import.meta.dirname, "../../desktop/scripts/notarize.cjs"),
    "utf8",
  );
  const loadHook = (
    env: Record<string, string>,
    notarize = vi.fn().mockResolvedValue(undefined),
  ) => {
    const exports: { default?: (context: object) => Promise<void> } = {};
    runInNewContext(notarizeSource, {
      exports,
      process: { env },
      console: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      require: (name: string) =>
        name === "@electron/notarize" ? { notarize } : require(name),
    });
    return { hook: exports.default!, notarize };
  };
  const context = {
    electronPlatformName: "darwin",
    appOutDir: "/tmp/test",
    packager: { appInfo: { productFilename: "Carvd Studio" } },
  };
  it.each(["APPLE_ID", "APPLE_ID_PASSWORD", "APPLE_TEAM_ID"])(
    "fails release notarization when %s is missing",
    async (missing) => {
      const env: Record<string, string> = {
        CARVD_REQUIRE_NOTARIZATION: "true",
        APPLE_ID: "test",
        APPLE_ID_PASSWORD: "test",
        APPLE_TEAM_ID: "test",
      };
      delete env[missing];
      const { hook, notarize } = loadHook(env);
      await expect(hook(context)).rejects.toThrow(
        "Release notarization requires",
      );
      expect(notarize).not.toHaveBeenCalled();
    },
  );
  it("preserves explicit local unsigned builds and non-macOS packaging", async () => {
    const { hook, notarize } = loadHook({});
    await expect(hook(context)).resolves.toBeUndefined();
    await expect(
      hook({ electronPlatformName: "linux" }),
    ).resolves.toBeUndefined();
    expect(notarize).not.toHaveBeenCalled();
  });
  it("submits complete release credentials and propagates notarization failures", async () => {
    const notarize = vi.fn().mockRejectedValue(new Error("submission failed"));
    const { hook } = loadHook(
      {
        CARVD_REQUIRE_NOTARIZATION: "true",
        APPLE_ID: "test",
        APPLE_ID_PASSWORD: "test",
        APPLE_TEAM_ID: "test",
      },
      notarize,
    );
    await expect(hook(context)).rejects.toThrow("submission failed");
    expect(notarize).toHaveBeenCalledWith(
      expect.objectContaining({
        appPath: "/tmp/test/Carvd Studio.app",
        tool: "notarytool",
      }),
    );
  });
});

describe("maintenance pull request automation", () => {
  it("uses the ordinary pull_request event for same-repository maintenance branches", () => {
    const require = createRequire(import.meta.url);
    const { load } = require("js-yaml");
    const workflow = load(
      readFileSync(
        resolve(
          import.meta.dirname,
          "../../../.github/workflows/auto-merge-maintenance-prs.yml",
        ),
        "utf8",
      ),
    );

    expect(workflow.on).toHaveProperty("pull_request");
    expect(workflow.on).not.toHaveProperty("pull_request_target");
    expect(workflow.on.pull_request.types).toEqual([
      "opened",
      "reopened",
      "synchronize",
      "ready_for_review",
      "edited",
    ]);
  });
});

describe("runtime license inventory line endings", () => {
  const require = createRequire(import.meta.url);
  const fs = require("node:fs");
  const script = resolve(
    import.meta.dirname,
    "../../desktop/scripts/update-license-inventory.cjs",
  );
  const source = readFileSync(script, "utf8");

  it.each(["\n", "\r\n"])(
    "checks current and stale inventories with %j endings",
    (ending) => {
      for (const stale of [false, true]) {
        const process = {
          argv: ["node", script, "--check"],
          exitCode: undefined as number | undefined,
        };
        const errors = vi.fn();
        runInNewContext(source, {
          __dirname: resolve(script, ".."),
          process,
          console: { error: errors },
          require: (name: string) =>
            name === "node:fs"
              ? {
                  ...fs,
                  readFileSync: (file: string, encoding: string) => {
                    const value = fs.readFileSync(file, encoding);
                    if (!file.endsWith("THIRD_PARTY_LICENSES.txt"))
                      return value;
                    const inventory = stale
                      ? value.replace(
                          "@radix-ui/react-accordion",
                          "@radix-ui/react-accordion-stale",
                        )
                      : value;
                    return inventory.replace(/\r?\n/g, ending);
                  },
                }
              : require(name),
        });
        expect(process.exitCode).toBe(stale ? 1 : undefined);
        expect(errors).toHaveBeenCalledTimes(stale ? 1 : 0);
      }
    },
  );
});
