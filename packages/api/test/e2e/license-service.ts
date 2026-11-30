// Executed only by the local runner; never bundled into the app.
import "reflect-metadata";
import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import type { Request, Response, NextFunction } from "express";
import { sql } from "drizzle-orm";
import { integrationContext } from "../integration/database-helper";
import { LegacyImportService } from "../../src/commerce/legacy-import.service";
import { LicensingService } from "../../src/licensing/licensing.service";
import { createApp } from "../../src/main";
import type { LegacyLicenseManifest } from "../../src/database/contracts";
import path from "node:path";
import { randomUUID } from "node:crypto";

async function main() {
  const context = await integrationContext();
  process.env.DATABASE_URL = context.databaseUrl;
  const importer = new LegacyImportService(context.commerce);
  const manifest = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, "../fixtures/legacy-manifest.v1.json"),
      "utf8",
    ),
  ) as LegacyLicenseManifest;
  manifest.licenses[0]!.activationLimit = 1;
  for (const [index, name] of [
    "pending",
    "wrong-device",
    "tamper",
    "limit",
    "ui",
  ].entries())
    manifest.licenses.push({
      ...manifest.licenses[0]!,
      id: String(502 + index),
      key: `SYNTHETIC-${name}`,
      activationLimit: name === "ui" ? 10 : 1,
    });
  const dryRun = await importer.import(manifest, "dry-run", true);
  const rows = await context.db.execute(
    sql`select count(*)::int as count from licenses`,
  );
  const dryRunWrites = rows.rows[0]!.count;
  assert.equal(dryRunWrites, 0);
  const apply = await importer.import(manifest, "apply", true);
  const replay = await importer.import(manifest, "apply", true);
  assert.equal(apply.ok, true);
  assert.deepEqual(replay.inserted, {
    customers: 0,
    purchases: 0,
    entitlements: 0,
    licenses: 0,
    activations: 0,
  });
  const app = await createApp();
  const modes = new Map<string, string>();
  const requests = new Map<string, number>();
  const syntheticKeys = new Set(manifest.licenses.map((row) => row.key));
  const keySources = new Map(manifest.licenses.map((row) => [row.key, row.id]));
  const reports = new Map<
    string,
    { dryRun: unknown; apply: unknown; replay: unknown; dryRunWrites: number }
  >();
  app.use("/v1/__fixture", async (req: Request, res: Response) => {
    const { action, key, mode, allocation } = req.body;
    if (action === "allocate") {
      const scope = randomUUID();
      const source = globalThis.structuredClone(manifest);
      const keys: Record<string, string> = {};
      for (const customer of source.customers)
        customer.id = `${scope}-${customer.id}`;
      for (const order of source.orders) {
        order.id = `${scope}-${order.id}`;
        order.customerId = `${scope}-${order.customerId}`;
      }
      for (const license of source.licenses) {
        const original = license.key;
        license.id = `${scope}-${license.id}`;
        license.orderId = `${scope}-${license.orderId}`;
        license.key = `SYNTHETIC-${scope}-${original}`;
        keys[original] = license.key;
        syntheticKeys.add(license.key);
        keySources.set(license.key, license.id);
      }
      for (const instance of source.instances) {
        instance.id = `${scope}-${instance.id}`;
        instance.licenseId = `${scope}-${instance.licenseId}`;
      }
      const dryRun = await importer.import(source, "dry-run", true);
      const rows = await context.db.execute(
        sql`select count(*)::int as count from licenses where source_license_id like ${`${scope}-%`}`,
      );
      const dryRunWrites = Number(rows.rows[0]!.count);
      assert.equal(dryRunWrites, 0);
      const apply = await importer.import(source, "apply", true);
      const replay = await importer.import(source, "apply", true);
      assert.equal(apply.ok, true);
      assert.equal(replay.inserted.licenses, 0);
      assert.equal(replay.inserted.activations, 0);
      reports.set(scope, { dryRun, apply, replay, dryRunWrites });
      return res.json({
        allocation: scope,
        keys,
        legacyInstanceId: source.instances[0]!.id,
      });
    }
    if (action === "report")
      return res.json(
        reports.get(allocation) ?? { dryRun, apply, replay, dryRunWrites },
      );
    if (!syntheticKeys.has(key))
      return res.status(400).json({ error: "synthetic key required" });
    if (action === "count") return res.json({ count: requests.get(key) ?? 0 });
    if (action === "mode" && ["online", "offline", "revoked"].includes(mode)) {
      modes.set(key, mode);
      if (mode === "revoked") {
        const sourceId = keySources.get(key)!;
        await context.db.execute(
          sql`update licenses set status = 'revoked' where source_license_id = ${sourceId}`,
        );
      }
      return res.json({ ok: true });
    }
    if (action === "occupy") {
      await app.get(LicensingService).activate({
        licenseKey: key,
        installationId: "991e3058-70f6-4d37-81af-50ba9bff07cc",
        deviceName: "Synthetic occupied slot",
      });
      return res.json({ ok: true });
    }
    return res.status(400).json({ error: "unknown fixture action" });
  });
  app.use("/v1/licenses", (req: Request, res: Response, next: NextFunction) => {
    const key = req.body?.licenseKey;
    if (syntheticKeys.has(key)) requests.set(key, (requests.get(key) ?? 0) + 1);
    const mode = modes.get(req.body?.licenseKey);
    if (mode === "offline") {
      req.socket.destroy();
      return;
    }
    next();
  });
  await app.init();
  const server = https.createServer(
    {
      key: fs.readFileSync(process.env.CARVD_E2E_TLS_KEY!),
      cert: fs.readFileSync(process.env.CARVD_E2E_TLS_CERT!),
    },
    app.getHttpAdapter().getInstance(),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.send?.({
    url: `https://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
  });
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await app.close();
    await context.close();
    process.exit(0);
  };
  process.once("SIGTERM", () => {
    void close();
  });
  process.once("SIGINT", () => {
    void close();
  });
}
main().catch(() => {
  process.stderr.write("Local synthetic licensing fixture failed\n");
  process.exit(1);
});
