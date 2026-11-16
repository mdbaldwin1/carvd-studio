import "reflect-metadata";
import {
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { requestIdMiddleware } from "./common/middleware/request-id.middleware";
import { ApiExceptionFilter } from "./common/filters/api-exception.filter";
import { ApiResponseInterceptor } from "./common/interceptors/api-response.interceptor";
import { strictValidationPipe } from "./common/validation";

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    bodyParser: false,
  });
  app.setGlobalPrefix("v1");
  app.use(requestIdMiddleware);
  app.use((req: Request, _res: Response, next: NextFunction) => {
    if (req.path !== "/v1" && !req.path.startsWith("/v1/"))
      return next(new NotFoundException());
    if (["POST", "PUT", "PATCH"].includes(req.method)) {
      if (Number(req.headers["content-length"]) > 16 * 1024)
        return next(new PayloadTooLargeException());
      if (!req.is("application/json"))
        return next(new UnsupportedMediaTypeException());
    }
    next();
  });
  app.useBodyParser("json", { limit: 16 * 1024, inflate: false });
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
