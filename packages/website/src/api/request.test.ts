import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "./request";
afterEach(() => vi.unstubAllGlobals());
it("requests API data with same-origin cookies, no referrer and no caching", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ count: 4 }));
  vi.stubGlobal("fetch", fetch);
  await expect(apiRequest("/v1/admin/summary")).resolves.toEqual({ count: 4 });
  expect(fetch).toHaveBeenCalledWith(
    "/v1/admin/summary",
    expect.objectContaining({
      credentials: "same-origin",
      mode: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      redirect: "error",
    }),
  );
});
it("reports the response status without reflecting sensitive error bodies", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response("private details", { status: 403 })),
  );
  await expect(apiRequest("/v1/admin/summary")).rejects.toMatchObject({
    status: 403,
    message: "Request failed (403)",
  });
});
