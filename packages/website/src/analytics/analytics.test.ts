import { beforeEach, describe, expect, it, vi } from "vitest";

const posthog = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn() }));

vi.mock("posthog-js", () => ({ default: posthog }));

describe("website analytics", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("initializes PostHog once with explicit privacy-safe settings", async () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "public-key");
    vi.stubEnv("VITE_POSTHOG_HOST", "https://us.i.posthog.com");
    const { initializeWebsiteAnalytics } = await import("./analytics");

    initializeWebsiteAnalytics();
    initializeWebsiteAnalytics();

    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.init).toHaveBeenCalledWith("public-key", {
      api_host: "https://us.i.posthog.com",
      autocapture: false,
      disable_session_recording: true,
      capture_pageview: false,
      capture_pageleave: false,
      before_send: expect.any(Function),
      save_campaign_params: false,
      save_referrer: false,
      advanced_disable_flags: true,
      persistence: "localStorage",
      request_batching: true,
    });
  });

  it("sends only catalog and protocol fields, removing SDK URL, campaign and profile properties", async () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "public-key");
    vi.stubEnv("VITE_POSTHOG_HOST", "https://example.test");
    const { initializeWebsiteAnalytics } = await import("./analytics");
    initializeWebsiteAnalytics();
    const filter = posthog.init.mock.calls[0][1].before_send;
    const source =
      window.location.origin + "/pricing?order=private-marker#private-marker";
    const event = {
      event: "checkout_started",
      uuid: "synthetic",
      properties: {
        token: "public-key",
        distinct_id: "anonymous",
        product: "desktop_license",
        location: "pricing-card",
        $current_url: source,
        $session_entry_url: source,
        $referrer: source,
        utm_campaign: "private-marker",
        $future_browser_property: { url: source },
      },
      $set_once: { initial_url: source },
    };
    const safe = filter(event);
    expect(JSON.stringify(safe)).not.toContain("private-marker");
    expect(safe.properties).toMatchObject({
      $current_url: window.location.origin + "/pricing",
      product: "desktop_license",
      token: "public-key",
      distinct_id: "anonymous",
    });
    expect(filter({ ...event, event: "unreviewed_event" })).toBeNull();
    expect(
      filter({
        ...event,
        properties: {
          ...event.properties,
          $current_url: window.location.origin + "/pricing?ref=private-marker",
        },
      }),
    ).toBeNull();
  });
  it("keeps referral capture analytics-free even before the code is consumed", async () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "public-key");
    vi.stubEnv("VITE_POSTHOG_HOST", "https://example.test");
    const { initializeWebsiteAnalytics, websiteAnalytics } =
      await import("./analytics");
    window.history.replaceState({}, "", "/pricing#ref=private-code");
    try {
      initializeWebsiteAnalytics();
      websiteAnalytics.capture("$pageview", {});
      expect(posthog.init).not.toHaveBeenCalled();
      expect(posthog.capture).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });
  it("drops an SDK event emitted while leaving for a protected route", async () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "public-key");
    vi.stubEnv("VITE_POSTHOG_HOST", "https://example.test");
    const { initializeWebsiteAnalytics } = await import("./analytics");
    initializeWebsiteAnalytics();
    const beforeSend = posthog.init.mock.calls[0][1].before_send;
    window.history.replaceState({}, "", "/admin");
    try {
      expect(beforeSend({ event: "$pageview", properties: {} })).toBeNull();
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });
  it.each([
    ["", "https://us.i.posthog.com"],
    ["public-key", ""],
  ])(
    "does nothing when a required PostHog setting is blank",
    async (key, host) => {
      vi.stubEnv("VITE_POSTHOG_KEY", key);
      vi.stubEnv("VITE_POSTHOG_HOST", host);
      const { initializeWebsiteAnalytics, websiteAnalytics } =
        await import("./analytics");

      initializeWebsiteAnalytics();
      websiteAnalytics.capture("download_clicked", {
        platform: "macos",
        location: "download-hero-card",
      });

      expect(posthog.init).not.toHaveBeenCalled();
      expect(posthog.capture).not.toHaveBeenCalled();
    },
  );

  it("contains PostHog capture failures", async () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "public-key");
    vi.stubEnv("VITE_POSTHOG_HOST", "https://us.i.posthog.com");
    posthog.capture.mockImplementationOnce(() => {
      throw new Error("offline");
    });
    const { initializeWebsiteAnalytics, websiteAnalytics } =
      await import("./analytics");

    initializeWebsiteAnalytics();

    expect(() =>
      websiteAnalytics.capture("checkout_started", {
        product: "desktop_license",
        location: "pricing-card",
      }),
    ).not.toThrow();
  });
});
