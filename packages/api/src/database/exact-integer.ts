// Preserve existing numeric API fields while serializing larger PostgreSQL integers exactly.
export function exactInteger(value: string): number | string {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) ? numeric : value;
}
