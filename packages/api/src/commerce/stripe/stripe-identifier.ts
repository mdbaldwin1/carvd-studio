export function isStripeIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 255 &&
    /^[a-zA-Z0-9_-]+$/.test(value)
  );
}
