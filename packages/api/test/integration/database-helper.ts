import { randomBytes } from "node:crypto";
import { RecoveryRepository } from "../../src/database/recovery.repository";
import { FieldEncryptionService } from "../../src/security/field-encryption.service";
import { connect } from "node:net";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "ws";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { sql, type SQL } from "drizzle-orm";
import * as schema from "../../src/database/schema";
import { Configuration } from "../../src/config/configuration";
import { CommerceRepository } from "../../src/database/commerce.repository";
import { LicenseRepository } from "../../src/database/license.repository";
import type { LegacyLicenseManifest } from "../../src/database/contracts";

const testEncryptionKey = randomBytes(32).toString("base64");

export async function integrationContext() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url)
    throw new Error("TEST_DATABASE_URL is required for integration tests");
  const target = new URL(url);
  if (target.hostname !== "127.0.0.1" || !target.pathname.endsWith("_test"))
    throw new Error(
      "Integration tests require a disposable loopback *_test database",
    );
  // Startup options apply to every helper and application pool connection.
  target.searchParams.set("options", "-c timezone=UTC");
  const databaseUrl = target.toString();
  const server = createServer();
  const proxy = new WebSocketServer({ server });
  proxy.on("connection", (socket) => {
    const upstream = connect(Number(target.port || "5432"), "127.0.0.1");
    socket.on("message", (data) => upstream.write(data as Buffer));
    socket.on("close", () => upstream.destroy());
    upstream.on("data", (data) => socket.send(data));
    upstream.on("close", () => socket.close());
    upstream.on("error", () => socket.close());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  neonConfig.webSocketConstructor = WebSocket;
  neonConfig.wsProxy = () =>
    `127.0.0.1:${(server.address() as AddressInfo).port}`;
  neonConfig.useSecureWebSocket = false;
  neonConfig.pipelineTLS = false;
  neonConfig.pipelineConnect = false;
  const pool = new Pool({ connectionString: databaseUrl, ssl: false });
  const db = drizzle(pool, { schema });
  process.env.FIELD_ENCRYPTION_ACTIVE_VERSION = "test";
  process.env.FIELD_ENCRYPTION_KEY_RING = JSON.stringify([
    ["test", testEncryptionKey],
  ]);
  const configuration = new Configuration();
  const recovery = new RecoveryRepository(
    new FieldEncryptionService(configuration),
    configuration,
  );
  process.env.LICENSE_KEY_HMAC_PEPPER = "synthetic-key-pepper";
  process.env.DEVICE_ID_HMAC_PEPPER = "synthetic-device-pepper";
  // Only the disposable database owner can lift the production append-only guards.
  // Scope the exception to this fixture reset and restore every guard before commit.
  async function truncateFixture(statement: SQL) {
    await db.transaction(async (tx) => {
      const tables = [
        "affiliate_eligibility",
        "affiliate_identity_history",
        "affiliate_payout_selection",
        "affiliate_payout_batches",
        "affiliate_reviews",
        "affiliate_acceptances",
        "affiliate_sales",
        "affiliate_entries",
        "affiliate_approvals",
        "affiliate_allocations",
      ];
      for (const table of tables)
        await tx.execute(
          sql`alter table ${sql.identifier(table)} disable trigger preserve_affiliate_history`,
        );
      await tx.execute(statement);
      for (const table of tables)
        await tx.execute(
          sql`alter table ${sql.identifier(table)} enable trigger preserve_affiliate_history`,
        );
    });
  }
  return {
    truncateFixture,
    databaseUrl,
    db,
    licenses: new LicenseRepository({ get: () => db }),
    commerce: new CommerceRepository(
      { get: () => db },
      configuration,
      recovery,
    ),
    async reset() {
      await truncateFixture(
        sql`truncate customers, products, provider_events, admin_command_attempts cascade`,
      );
    },
    async close() {
      await pool.end();
      proxy.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export function manifest(key = "Test-Key"): LegacyLicenseManifest {
  return {
    version: 1,
    provider: "lemonsqueezy",
    testMode: true,
    customers: [
      {
        id: "customer-1",
        email: " Buyer@Example.invalid ",
        displayName: "Test Buyer",
      },
    ],
    orders: [
      {
        id: "order-1",
        customerId: "customer-1",
        productId: "product-1",
        variantId: "variant-1",
        status: "paid",
        purchasedAt: "2026-01-01T00:00:00Z",
        refundedAt: null,
      },
    ],
    mappings: [
      {
        productId: "product-1",
        variantId: "variant-1",
        productCode: "carvd-studio",
        planCode: "desktop-v1-perpetual",
      },
    ],
    licenses: [
      {
        id: "license-1",
        orderId: "order-1",
        key,
        status: "active",
        activationLimit: 1,
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
    instances: [],
  };
}
