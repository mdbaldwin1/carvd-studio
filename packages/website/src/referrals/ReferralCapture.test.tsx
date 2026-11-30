import { StrictMode } from "react";
import { expect, it, vi, afterEach } from "vitest";
import { render, waitFor, screen } from "@testing-library/react";
import App from "../App";
const metrics = vi.hoisted(() => ({
  init: vi.fn(),
  capture: vi.fn(),
  vercel: vi.fn(() => null),
}));
vi.mock("../analytics/analytics", () => ({
  initializeWebsiteAnalytics: metrics.init,
  websiteAnalytics: { capture: metrics.capture },
}));
vi.mock("@vercel/analytics/react", () => ({ Analytics: metrics.vercel }));
vi.mock("@vercel/speed-insights/react", () => ({
  SpeedInsights: metrics.vercel,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it.each([
  ["/#ref=woodshop", true],
  ["/pricing?ref=woodshop", false],
])(
  "consumes %s once before public instrumentation, even when exchange fails",
  async (path, ok) => {
    window.history.replaceState({}, "", String(path));
    const fetcher = vi.fn(async () =>
      ok ? Response.json({ accepted: true }) : Promise.reject(new Error()),
    );
    vi.stubGlobal("fetch", fetcher);
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        "/v1/referrals/exchange",
        expect.objectContaining({
          credentials: "same-origin",
          referrerPolicy: "no-referrer",
          body: JSON.stringify({ code: "woodshop" }),
        }),
      ),
    );
    expect(await screen.findByRole("heading", { level: 1 })).toBeVisible();
    expect(
      fetcher.mock.calls.filter(
        ([p]: unknown[]) => p === "/v1/referrals/exchange",
      ),
    ).toHaveLength(1);
    expect(
      JSON.stringify([
        window.location.href,
        window.history.state,
        window.localStorage,
        window.sessionStorage,
        document.cookie,
      ]),
    ).not.toContain("woodshop");
    for (const fn of Object.values(metrics)) expect(fn).not.toHaveBeenCalled();
  },
);
