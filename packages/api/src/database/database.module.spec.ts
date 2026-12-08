import { Logger } from "@nestjs/common";
import type { Pool } from "@neondatabase/serverless";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../main";
import { Configuration } from "../config/configuration";
import { DatabaseModule } from "./database.module";
import { AdminRepository } from "./admin.repository";
import { CommerceRepository } from "./commerce.repository";
import { LicenseRepository } from "./license.repository";
import { DRIZZLE_DATABASE, LazyNeonDatabase } from "./database.provider";
import { EntitlementsService } from "../entitlements/entitlements.service";

describe("database boundary", () => {
  it("injects repositories lazily without reading credentials and hides the raw provider", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    const app = await createApp();
    try {
      expect(app.get(AdminRepository)).toBeInstanceOf(AdminRepository);
      expect(app.get(CommerceRepository)).toBeInstanceOf(CommerceRepository);
      expect(app.get(LicenseRepository)).toBeInstanceOf(LicenseRepository);
      expect(app.get(EntitlementsService)).toBeInstanceOf(EntitlementsService);
      expect(Reflect.getMetadata("exports", DatabaseModule)).not.toContain(
        DRIZZLE_DATABASE,
      );
    } finally {
      await app.close();
      if (previous !== undefined) process.env.DATABASE_URL = previous;
    }
  });

  it("attaches the lazy pool to the serverless lifecycle exactly once", async () => {
    const attach = vi.fn();
    const configuration = {
      databaseUrl: "postgres://user:secret@localhost:5432/carvd",
    } as Configuration;
    const database = new LazyNeonDatabase(configuration, attach);

    expect(attach).not.toHaveBeenCalled();
    expect(database.get()).toBe(database.get());
    expect(attach).toHaveBeenCalledOnce();
    expect(attach.mock.calls[0]?.[0]).toMatchObject({
      options: expect.objectContaining({
        connectionString: configuration.databaseUrl,
      }),
    });

    await database.onApplicationShutdown();
  });

  it("contains idle pool errors without exposing their details or closing the reusable pool", async () => {
    const configuration = {
      databaseUrl: "postgres://user:secret@localhost:5432/carvd",
    } as Configuration;
    const database = new LazyNeonDatabase(configuration, vi.fn());
    const warning = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);

    database.get();
    const pool = (database as unknown as { pool: Pool }).pool;
    const sensitiveError = new Error(
      "socket failed for postgres://user:secret@localhost/carvd",
    );
    const sensitiveClient = { password: "secret" };

    expect(() =>
      pool.emit("error", sensitiveError, sensitiveClient),
    ).not.toThrow();
    expect(warning).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledWith(
      "An idle database connection failed; the pool will replace it.",
    );
    expect(pool.ended).toBe(false);
    expect(database.get()).toBe(database.get());

    warning.mockRestore();
    await database.onApplicationShutdown();
  });
});
