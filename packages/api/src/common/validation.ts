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
      // Nest/class-transformer silently strip these keys before whitelist checks.
      // Reject them explicitly so unknown request fields never reach domain work.
      const pending = [value];
      while (pending.length > 0) {
        const current = pending.pop();
        if (typeof current !== "object" || current === null) continue;
        for (const [key, entry] of Object.entries(current)) {
          if (key === "__proto__" || key === "constructor")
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
