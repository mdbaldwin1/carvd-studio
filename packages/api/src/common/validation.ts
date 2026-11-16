import {
  BadRequestException,
  ValidationPipe,
  type ArgumentMetadata,
  type Type,
  type ValidationPipeOptions,
} from "@nestjs/common";

class StrictValidationPipe extends ValidationPipe {
  override async transform(
    value: unknown,
    metadata: ArgumentMetadata,
  ): Promise<unknown> {
    if (metadata.type === "body") {
      // Nest/class-transformer can silently drop Object.prototype members before
      // whitelist validation. Check the prototype's own names rather than a
      // blacklist, and inspect every depth before transformation can discard them.
      const pending = [value];
      while (pending.length > 0) {
        const current = pending.pop();
        if (typeof current !== "object" || current === null) continue;
        for (const [key, entry] of Object.entries(current)) {
          if (Object.hasOwn(Object.prototype, key))
            throw new BadRequestException();
          if (typeof entry === "object" && entry !== null) pending.push(entry);
        }
      }
    }
    return super.transform(value, metadata);
  }
}

const options: ValidationPipeOptions = {
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  forbidUnknownValues: true,
  validationError: { target: false, value: false },
  disableErrorMessages: true,
};

export function strictValidationPipe(expectedType?: Type): ValidationPipe {
  return new StrictValidationPipe({ ...options, expectedType });
}
