import { afterEach, expect, it, vi } from "vitest";
import { ServiceUnavailableException } from "@nestjs/common";
import { DeliveryController } from "./delivery.controller";
import type { DeliveryService } from "./delivery.service";
afterEach(() => vi.unstubAllEnvs());
it("rejects a cron bearer reused from a privileged provider credential", () => {
  const value = "test-config-reused-across-credential-boundaries";
  vi.stubEnv("CRON_SECRET", value);
  vi.stubEnv("STRIPE_SECRET_KEY", value);
  const job = { run: vi.fn() };
  const controller = new DeliveryController(job as unknown as DeliveryService);
  expect(() => controller.run("Bearer " + value)).toThrow(
    ServiceUnavailableException,
  );
  expect(job.run).not.toHaveBeenCalled();
});
