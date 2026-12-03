import type { INestApplication, RawBodyRequest } from "@nestjs/common";
import type { Request, Response, NextFunction } from "express";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { setImmediate } from "node:timers";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import vercelHandler, { createApp, dispatchRequest } from "../src/main";
import { HealthModule } from "../src/health/health.module";
import { LicensingModule } from "../src/licensing/licensing.module";
import { EntitlementsModule } from "../src/entitlements/entitlements.module";
import { CommerceModule } from "../src/commerce/commerce.module";
import { DatabaseModule } from "../src/database/database.module";
import { SecurityModule } from "../src/security/security.module";
import { LicenseKeyService } from "../src/security/license-key.service";
import { CertificateService } from "../src/security/certificate.service";
import { Configuration } from "../src/config/configuration";

describe("Nest application bootstrap", () => {
  let app: INestApplication;
  let capturedRawBody: Buffer | undefined;
  let capturedParsedBody: unknown;

  beforeAll(async () => {
    app = await createApp();
    // Observe the completed request after the application's real parser has run.
    app.use(
      (req: RawBodyRequest<Request>, res: Response, next: NextFunction) => {
        res.on("finish", () => {
          if (req.method === "POST") {
            capturedRawBody = req.rawBody;
            capturedParsedBody = req.body;
          }
        });
        next();
      },
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("exports a request handler for the Vercel function runtime", async () => {
    expect(vercelHandler).toEqual(expect.any(Function));
    const response = await request(vercelHandler).get("/v1/health").expect(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("keeps the Vercel invocation open until Express finishes the response", async () => {
    const response = new EventEmitter() as ServerResponse;
    let settled = false;
    const pending = dispatchRequest(
      (_request, result) => {
        setImmediate(() => result.emit("finish"));
      },
      {} as IncomingMessage,
      response,
    ).then(() => {
      settled = true;
    });

    expect(settled).toBe(false);
    await pending;
    expect(settled).toBe(true);
  });

  it("exposes process health under the global v1 prefix without secrets", async () => {
    const response = await request(app.getHttpServer())
      .get("/v1/health")
      .expect(200);
    expect(response.body).toEqual({ status: "ok" });
    await request(app.getHttpServer()).get("/health").expect(404);
  });

  it("composes all six modules with injectable security providers", () => {
    for (const module of [
      HealthModule,
      LicensingModule,
      EntitlementsModule,
      CommerceModule,
      DatabaseModule,
      SecurityModule,
    ]) {
      expect(app.get(module)).toBeInstanceOf(module);
    }
    expect(app.get(LicenseKeyService)).toBeInstanceOf(LicenseKeyService);
    expect(app.get(CertificateService)).toBeInstanceOf(CertificateService);
    expect(app.get(Configuration)).toBeInstanceOf(Configuration);
  });

  it("uses Express and captures exact raw JSON bytes alongside the parsed body", async () => {
    expect(app.getHttpAdapter().getType()).toBe("express");
    await request(app.getHttpServer())
      .post("/v1/raw-body-probe")
      .set("Content-Type", "application/json")
      .send('{ "probe" : true }')
      .expect(404);
    expect(capturedRawBody).toEqual(Buffer.from('{ "probe" : true }'));
    expect(capturedParsedBody).toEqual({ probe: true });
  });
});
