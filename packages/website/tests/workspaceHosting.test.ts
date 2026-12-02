import { getTransformedRoutes } from "@vercel/routing-utils";
import { isProtectedPath } from "../src/analytics/route-privacy";
import { afterEach, expect, it, vi } from "vitest";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});
it("forwards production API requests directly before the SPA fallback", async () => {
  vi.stubEnv("CARVD_API_ORIGIN", "https://isolated.example.test");
  vi.stubEnv("VERCEL_ENV", "production");
  const { config } = await import("../vercel");
  expect(config.rewrites[0]).toEqual({
    source: "/v1/:path*",
    destination: "https://isolated.example.test/v1/:path*",
  });
});
it("routes preview API requests through the trusted website function", async () => {
  vi.stubEnv("CARVD_API_ORIGIN", "https://isolated.example.test");
  vi.stubEnv("VERCEL_ENV", "preview");
  const { config } = await import("../vercel");
  expect(config.rewrites[0]).toEqual({
    source: "/v1/:path*",
    destination: "/api/trusted-api/:path*",
  });
});
it("never defaults a preview to production", async () => {
  vi.stubEnv("CARVD_API_ORIGIN", "");
  const { config } = await import("../vercel");
  expect(
    config.rewrites.some((rule) => rule.destination.startsWith("https://")),
  ).toBe(false);
});

async function documentHeaders(url: string) {
  const { config } = await import("../vercel");
  const result = getTransformedRoutes({ headers: config.headers });
  expect(result.error).toBeNull();
  const pathname = new URL(url, "https://website.example.test").pathname;
  const headers: Record<string, string> = {};
  for (const rule of result.routes ?? []) {
    if ("src" in rule && rule.headers && new RegExp(rule.src).test(pathname))
      Object.assign(headers, rule.headers);
  }
  return headers;
}
it.each([
  "/admin",
  "/affiliate/program",
  "/sign-in",
  "/sign-in/",
  "/SiGn-In?token=opaque",
  "/s%49gn%2Din?token=opaque",
  "/%53%49%47%4e%2d%49%4E?token=opaque",
  "/%61D%4dIn/customers",
  "/%41fFi%4ciA%74e/history/",
])("applies private headers before the SPA loads for %s", async (path) => {
  expect(
    isProtectedPath(new URL(path, "https://website.example.test").pathname),
  ).toBe(true);
  expect(await documentHeaders(path)).toMatchObject({
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": expect.stringContaining("script-src 'self'"),
  });
});
it.each([
  "/",
  "/features",
  "/administer",
  "/affiliate-program",
  "/sign-instructions",
  "/assets/site.js",
])("keeps %s in its original public scope", async (path) => {
  expect(await documentHeaders(path)).not.toHaveProperty(
    "Content-Security-Policy",
  );
});
