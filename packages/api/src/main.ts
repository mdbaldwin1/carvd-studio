import "reflect-metadata";
import {
  type Type,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import type { IncomingMessage } from "node:http";
import { NestFactory } from "@nestjs/core";
import { AuthService } from "./auth/auth";
import { AppModule } from "./app.module";
import { requestIdMiddleware } from "./common/middleware/request-id.middleware";
import { ApiExceptionFilter } from "./common/filters/api-exception.filter";
import { ApiResponseInterceptor } from "./common/interceptors/api-response.interceptor";
import { strictValidationPipe } from "./common/validation";

export async function createApp(
  rootModule: Type = AppModule,
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(rootModule, {
    rawBody: true,
    bodyParser: false,
  });
  app.setGlobalPrefix("v1");
  app.use(requestIdMiddleware);
  const auth = app.get(AuthService);
  app.use((req: Request, res: Response, next: NextFunction) =>
    auth.cors(req, res, next),
  );
  app
    .getHttpAdapter()
    .getInstance()
    .all("/v1/auth/*splat", (req: Request, res: Response, next: NextFunction) =>
      auth.handle(req, res).catch(next),
    );
  const isWebhook = (req: IncomingMessage) =>
    req.method === "POST" &&
    /^\/v1\/webhooks\/(?:lemonsqueezy|stripe)\/?$/i.test((req as Request).path);
  app.use((req: Request, _res: Response, next: NextFunction) => {
    if (req.path !== "/v1" && !req.path.startsWith("/v1/"))
      return next(new NotFoundException());
    if (["POST", "PUT", "PATCH"].includes(req.method)) {
      if (Number(req.headers["content-length"]) > 16 * 1024)
        return next(new PayloadTooLargeException());
      if (!req.is("application/json"))
        return next(new UnsupportedMediaTypeException());
      if (isWebhook(req)) {
        const charsets = (req.headers["content-type"] ?? "").matchAll(
          /;\s*charset\s*=\s*(?:"([^"]*)"|([^;\s]*))/gi,
        );
        for (const [, quoted, plain] of charsets)
          if ((quoted ?? plain)?.toLowerCase() !== "utf-8")
            return next(new UnsupportedMediaTypeException());
      }
    }
    next();
  });
  // Official webhook objects fit the same conservative limit. Keep their bytes
  // unparsed until the controller authenticates them; ordinary DTOs retain JSON parsing.
  app.useBodyParser("raw", {
    type: isWebhook,
    limit: 16 * 1024,
    inflate: false,
  });
  app.useBodyParser("json", {
    type: (req: IncomingMessage) =>
      !isWebhook(req) && Boolean((req as Request).is("application/json")),
    limit: 16 * 1024,
    inflate: false,
  });
  app.useGlobalPipes(strictValidationPipe());
  app.useGlobalFilters(new ApiExceptionFilter());
  app.useGlobalInterceptors(new ApiResponseInterceptor());
  return app;
}

async function bootstrap(): Promise<void> {
  const app = await createApp();
  await app.listen(process.env.PORT ?? 3000);
}

// Vercel loads the detected entrypoint; tests construct and close their own app.
if (process.env.NODE_ENV !== "test") void bootstrap();
