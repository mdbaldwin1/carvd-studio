/** PostgreSQL text cannot contain U+0000. Preserve all other Unicode verbatim. */
export const isPostgresText = (value: string): boolean => !value.includes("\0");

/** The import contract uses UTC ISO years 0001..9999, within both Date and PG's range. */
export function isPostgresUtcTimestamp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value) ||
    value.startsWith("0000-")
  )
    return false;
  const date = new Date(value);
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 19) === value.slice(0, 19)
  );
}
