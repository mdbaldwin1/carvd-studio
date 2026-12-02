import { getVercelOidcToken } from "@vercel/oidc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "./[...path]";

vi.mock("@vercel/oidc", () => ({ getVercelOidcToken: vi.fn() }));

const oidc = vi.mocked(getVercelOidcToken);

describe("trusted preview API proxy", () => {
  beforeEach(() => {
    vi.stubEnv("CARVD_API_ORIGIN", "https://preview-api.example.test");
    oidc.mockResolvedValue("short-lived-oidc-token");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("forwards the request and returns API cookies without forwarding trusted headers", async () => {
    const upstreamHeaders = new Headers({
      "Content-Type": "application/json",
    });
    upstreamHeaders.append("Set-Cookie", "session=one; Secure; HttpOnly");
    upstreamHeaders.append("Set-Cookie", "challenge=two; Secure; HttpOnly");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response('{"ok":true}', {
        status: 201,
        headers: upstreamHeaders,
      }),
    );

    const response = await handler(
      new Request(
        "https://preview-web.example.test/api/trusted-api/auth/sign-in/email?next=admin",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: "carvd.session=browser",
            "Idempotency-Key": "request-once",
            "X-Vercel-Protection-Bypass": "caller-secret",
            "X-Vercel-Trusted-Oidc-Idp-Token": "caller-token",
            "X-Vercel-Forwarded-For": "198.51.100.10",
            Forwarded: "for=198.51.100.10",
          },
          body: '{"email":"owner@example.test"}',
        },
      ),
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.getSetCookie()).toEqual([
      "session=one; Secure; HttpOnly",
      "challenge=two; Secure; HttpOnly",
    ]);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://preview-api.example.test/v1/auth/sign-in/email?next=admin",
    );
    expect(init.method).toBe("POST");
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe(
      '{"email":"owner@example.test"}',
    );
    const headers = new Headers(init.headers);
    expect(headers.get("cookie")).toBe("carvd.session=browser");
    expect(headers.get("idempotency-key")).toBe("request-once");
    expect(headers.get("x-vercel-trusted-oidc-idp-token")).toBe(
      "short-lived-oidc-token",
    );
    expect(headers.has("x-vercel-protection-bypass")).toBe(false);
    expect(headers.has("x-vercel-forwarded-for")).toBe(false);
    expect(headers.has("forwarded")).toBe(false);
  });

  it.each(["CONNECT", "TRACE"])(
    "rejects the unsafe %s method",
    async (method) => {
      const request = new Request(
        "https://preview-web.example.test/api/trusted-api/health",
      );
      Object.defineProperty(request, "method", { value: method });
      const response = await handler(request);
      expect(response.status).toBe(405);
      expect(response.headers.get("Allow")).toBe(
        "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
      );
    },
  );

  it.each([
    ["", "short-lived-oidc-token"],
    ["http://preview-api.example.test", "short-lived-oidc-token"],
    ["https://preview-api.example.test/path", "short-lived-oidc-token"],
    ["https://preview-api.example.test", ""],
  ])("fails closed for invalid configuration %#", async (origin, token) => {
    vi.stubEnv("CARVD_API_ORIGIN", origin);
    oidc.mockResolvedValue(token);
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await handler(
      new Request("https://preview-web.example.test/api/trusted-api/health"),
    );
    expect(response.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a bounded error when the protected API cannot be reached", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("private detail"),
    );
    const response = await handler(
      new Request("https://preview-web.example.test/api/trusted-api/health"),
    );
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("");
  });

  it("rejects a path that escaped the trusted catch-all prefix", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await handler(
      new Request(
        "https://preview-web.example.test/api/trusted-api/%2e%2e/admin",
      ),
    );
    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
