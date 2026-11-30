import type { Readable } from "node:stream";
import { NestFactory } from "@nestjs/core";
import { CommerceModule } from "../src/commerce/commerce.module";
import {
  LegacyImportService,
  ManifestValidationError,
  validateLegacyManifest,
} from "../src/commerce/legacy-import.service";
import { legacyTestMode } from "./export-lemonsqueezy";
import { resolveDeploymentEnvironment } from "../src/config/configuration";
interface ServiceContext {
  service: Pick<LegacyImportService, "import">;
  close: () => Promise<void>;
}
async function openService(): Promise<ServiceContext> {
  const app = await NestFactory.createApplicationContext(CommerceModule, {
    logger: false,
    abortOnError: false,
  });
  return { service: app.get(LegacyImportService), close: () => app.close() };
}
export async function runImport(
  args: string[],
  input: Readable,
  env: Record<string, string | undefined>,
  io: { stdout: (s: string) => void; stderr: (s: string) => void },
  open: () => Promise<ServiceContext> = openService,
): Promise<number> {
  let context: ServiceContext | undefined;
  let code = 1;
  try {
    if (args.length !== 1 || !["--dry-run", "--apply"].includes(args[0]!))
      throw new Error("legacy_import_mode_required");
    const testMode = legacyTestMode(env);
    if (resolveDeploymentEnvironment(env) === "production" && testMode)
      throw new Error("legacy_mode_mismatch");
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of input) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > 64 * 1024 * 1024)
        throw new Error("legacy_manifest_too_large");
      chunks.push(buffer);
    }
    // One bounded JSON document is required; reject npm banners, truncation, and concatenated exports.
    const manifest = validateLegacyManifest(
      JSON.parse(Buffer.concat(chunks).toString("utf8")),
    );
    if (manifest.testMode !== testMode) throw new Error("legacy_mode_mismatch");
    context = await open();
    const report = await context.service.import(
      manifest,
      args[0] === "--apply" ? "apply" : "dry-run",
      testMode,
    );
    io.stdout(JSON.stringify(report) + "\n");
    code = report.ok ? 0 : 1;
  } catch (error) {
    if (error instanceof ManifestValidationError)
      io.stderr(
        JSON.stringify({
          error: "invalid_legacy_manifest",
          conflicts: error.conflicts,
        }) + "\n",
      );
    else
      io.stderr(
        "Legacy import failed; check input, mode, and server configuration.\n",
      );
  } finally {
    try {
      await context?.close();
    } catch {
      io.stderr("Legacy import cleanup failed.\n");
      code = 1;
    }
  }
  return code;
}
if (require.main === module) {
  runImport(process.argv.slice(2), process.stdin, process.env, {
    stdout: (s) => {
      process.stdout.write(s);
    },
    stderr: (s) => {
      process.stderr.write(s);
    },
  }).then((code) => {
    process.exitCode = code;
  });
}
