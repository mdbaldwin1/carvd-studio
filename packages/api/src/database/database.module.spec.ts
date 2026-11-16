import { describe, expect, it } from "vitest";
import { createApp } from "../main";
import { DatabaseModule } from "./database.module";
import { CommerceRepository } from "./commerce.repository";
import { LicenseRepository } from "./license.repository";
import { DRIZZLE_DATABASE } from "./database.provider";
import { EntitlementsService } from "../entitlements/entitlements.service";

describe("database boundary", () => {
  it("injects repositories lazily without reading credentials and hides the raw provider", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    const app = await createApp();
    try {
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
});
