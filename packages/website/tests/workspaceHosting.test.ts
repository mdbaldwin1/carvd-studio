import { afterEach, expect, it, vi } from "vitest";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});
it("forwards API requests to the environment's configured origin before the SPA fallback", async () => {
  vi.stubEnv("CARVD_API_ORIGIN", "https://isolated.example.test");
  const { config } = await import("../vercel");
  expect(config.rewrites[0]).toEqual({
    source: "/v1/:path*",
    destination: "https://isolated.example.test/v1/:path*",
  });
});
it("never defaults a preview to production and sends protected documents without referrers or caching", async () => {
  vi.stubEnv("CARVD_API_ORIGIN", "");
  const { config } = await import("../vercel");
  expect(
    config.rewrites.some((rule) => rule.destination.startsWith("https://")),
  ).toBe(false);
  for (const path of ["admin", "affiliate", "sign-in"]) {
    expect(config.headers).toContainEqual({
      source: `/${path}/:path*`,
      headers: expect.arrayContaining([
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "Cache-Control", value: "no-store" },
        {
          key: "Content-Security-Policy",
          value: expect.stringContaining("script-src 'self'"),
        },
      ]),
    });
  }
});
