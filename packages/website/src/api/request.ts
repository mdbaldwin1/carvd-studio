export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly requiresRecentTotp = false,
    readonly reconciliationPending = false,
  ) {
    super(`Request failed (${status})`);
  }
}

export async function apiRequest<T>(
  path: `/v1/${string}`,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok)
    throw new ApiError(
      response.status,
      response.status === 403 &&
        response.headers.get("Carvd-Auth-Challenge") === "recent-totp",
      response.status === 409 &&
        response.headers.get("Carvd-Affiliate-Action") ===
          "reconciliation-pending",
    );
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
