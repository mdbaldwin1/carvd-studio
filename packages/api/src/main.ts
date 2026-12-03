import "reflect-metadata";
import {
  type Type,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import type {
  IncomingMessage,
  RequestListener,
  ServerResponse,
} from "node:http";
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
  const webhookPath = (req: IncomingMessage, path: string) =>
    req.method === "POST" &&
    (req as Request).path.replace(/\/$/, "").toLowerCase() === path;
  const stripeWebhook = (req: IncomingMessage) =>
    webhookPath(req, "/v1/webhooks/stripe");
  const lemonWebhook = (req: IncomingMessage) =>
    webhookPath(req, "/v1/webhooks/lemonsqueezy");
  const isWebhook = (req: IncomingMessage) =>
    stripeWebhook(req) || lemonWebhook(req);
  const stripeLimit = 1024 * 1024,
    ordinaryLimit = 16 * 1024;
  app.use((req: Request, _res: Response, next: NextFunction) => {
    if (req.path !== "/v1" && !req.path.startsWith("/v1/"))
      return next(new NotFoundException());
    if (["POST", "PUT", "PATCH"].includes(req.method)) {
      if (
        Number(req.headers["content-length"]) >
        (stripeWebhook(req) ? stripeLimit : ordinaryLimit)
      )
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
  // Dispute evidence can contain 150,000 characters plus JSON and UTF-8 overhead.
  app.useBodyParser("raw", {
    type: stripeWebhook,
    limit: stripeLimit,
    inflate: false,
  });
  app.useBodyParser("raw", {
    type: lemonWebhook,
    limit: ordinaryLimit,
    inflate: false,
  });
  app.useBodyParser("json", {
    type: (req: IncomingMessage) =>
      !isWebhook(req) && Boolean((req as Request).is("application/json")),
    limit: ordinaryLimit,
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

let vercelServer: Promise<RequestListener> | undefined;

async function createVercelServer(): Promise<RequestListener> {
  const app = await createApp();
  await app.init();
  return app.getHttpAdapter().getInstance() as RequestListener;
}

export async function dispatchRequest(
  server: RequestListener,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      res.off("finish", finish);
      res.off("close", finish);
      res.off("error", fail);
    };
    const finish = () => {
      cleanup();
      resolve();
    };
    const fail = (error: Error) => {
      cleanup();
      reject(error);
    };
    res.once("finish", finish);
    res.once("close", finish);
    res.once("error", fail);
    try {
      server(req, res);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const server = await (vercelServer ??= createVercelServer());
  await dispatchRequest(server, req, res);
}

// Vercel invokes the exported handler; local development owns a listening port.
if (process.env.NODE_ENV !== "test" && process.env.VERCEL !== "1")
  void bootstrap();
