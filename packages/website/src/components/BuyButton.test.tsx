import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import BuyButton from "./BuyButton";
import { websiteAnalytics } from "../analytics/analytics";

vi.mock("../analytics/analytics", () => ({
  websiteAnalytics: { capture: vi.fn() },
}));

// Helper to render with router
const renderWithRouter = (ui: React.ReactElement) => {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
};

describe("BuyButton", () => {
  beforeEach(() => {
    vi.resetModules();
    (window.open as ReturnType<typeof vi.fn>).mockClear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("rendering", () => {
    it("renders with default button text", () => {
      renderWithRouter(<BuyButton />);
      expect(screen.getByText("Buy License - $99.99")).toBeInTheDocument();
    });

    it("renders with custom children", () => {
      renderWithRouter(<BuyButton>Custom Purchase Text</BuyButton>);
      expect(screen.getByText("Custom Purchase Text")).toBeInTheDocument();
    });

    it("applies default className", () => {
      renderWithRouter(<BuyButton />);
      const button = screen.getByRole("link");
      // Uses shadcn Button styles (inline-flex, rounded-md, etc.)
      expect(button).toHaveClass("inline-flex");
      expect(button).toHaveClass("rounded-md");
    });

    it("applies custom className", () => {
      renderWithRouter(<BuyButton className="custom-btn-class" />);
      const button = screen.getByRole("link");
      expect(button).toHaveClass("custom-btn-class");
    });

    it("has href pointing to /pricing", () => {
      renderWithRouter(<BuyButton />);
      const button = screen.getByRole("link");
      expect(button).toHaveAttribute("href", "/pricing");
    });

    it("is an anchor element", () => {
      renderWithRouter(<BuyButton />);
      const button = screen.getByRole("link");
      expect(button.tagName).toBe("A");
    });
  });

  describe("click behavior", () => {
    it("navigates to /pricing when checkout URL is not configured", async () => {
      vi.stubEnv("VITE_LEMON_SQUEEZY_CHECKOUT_URL", "");

      // Re-import to pick up new env
      const { default: BuyButtonFresh } = await import("./BuyButton");

      renderWithRouter(<BuyButtonFresh />);
      const button = screen.getByRole("link");

      // Click should not call window.open when not configured
      fireEvent.click(button);

      // window.open should not be called
      expect(window.open).not.toHaveBeenCalled();
    });

    it("opens checkout in new tab when URL is configured", async () => {
      const checkoutUrl = "https://store.lemonsqueezy.com/checkout/buy/123";
      vi.stubEnv("VITE_LEMON_SQUEEZY_CHECKOUT_URL", checkoutUrl);

      // Re-import to pick up new env
      const { default: BuyButtonFresh } = await import("./BuyButton");

      renderWithRouter(<BuyButtonFresh />);
      const button = screen.getByRole("link");

      fireEvent.click(button);

      expect(window.open).toHaveBeenCalledWith(checkoutUrl, "_blank");
    });

    it("captures checkout with its stable location before opening checkout", async () => {
      const checkoutUrl = "https://store.lemonsqueezy.com/checkout/buy/123";
      vi.stubEnv("VITE_LEMON_SQUEEZY_CHECKOUT_URL", checkoutUrl);
      const { default: BuyButtonFresh } = await import("./BuyButton");
      renderWithRouter(<BuyButtonFresh location="home-cta" />);

      fireEvent.click(screen.getByRole("link"));

      expect(websiteAnalytics.capture).toHaveBeenCalledWith(
        "checkout_started",
        {
          product: "desktop_license",
          location: "home-cta",
        },
      );
      expect(window.open).toHaveBeenCalledWith(checkoutUrl, "_blank");
      expect(
        vi.mocked(websiteAnalytics.capture).mock.invocationCallOrder[0],
      ).toBeLessThan(
        (window.open as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0],
      );
    });

    it("uses pricing-card as its default checkout location", async () => {
      vi.stubEnv(
        "VITE_LEMON_SQUEEZY_CHECKOUT_URL",
        "https://store.lemonsqueezy.com/checkout/buy/123",
      );
      const { default: BuyButtonFresh } = await import("./BuyButton");
      renderWithRouter(<BuyButtonFresh />);

      fireEvent.click(screen.getByRole("link"));

      expect(websiteAnalytics.capture).toHaveBeenCalledWith(
        "checkout_started",
        {
          product: "desktop_license",
          location: "pricing-card",
        },
      );
    });

    it("opens checkout when analytics capture fails", async () => {
      const checkoutUrl = "https://store.lemonsqueezy.com/checkout/buy/123";
      vi.stubEnv("VITE_LEMON_SQUEEZY_CHECKOUT_URL", checkoutUrl);
      vi.mocked(websiteAnalytics.capture).mockImplementationOnce(() => {
        throw new Error("offline");
      });
      const { default: BuyButtonFresh } = await import("./BuyButton");
      renderWithRouter(<BuyButtonFresh />);

      fireEvent.click(screen.getByRole("link"));

      expect(websiteAnalytics.capture).toHaveBeenCalledTimes(1);
      expect(window.open).toHaveBeenCalledWith(checkoutUrl, "_blank");
    });

    it("prevents default navigation when opening checkout", async () => {
      vi.stubEnv(
        "VITE_LEMON_SQUEEZY_CHECKOUT_URL",
        "https://store.lemonsqueezy.com/checkout/buy/123",
      );

      const { default: BuyButtonFresh } = await import("./BuyButton");

      renderWithRouter(<BuyButtonFresh />);
      const button = screen.getByRole("link");

      const clickEvent = new MouseEvent("click", { bubbles: true });
      const preventDefaultSpy = vi.spyOn(clickEvent, "preventDefault");

      button.dispatchEvent(clickEvent);

      expect(preventDefaultSpy).toHaveBeenCalled();
    });
  });

  describe("accessibility", () => {
    it("is focusable", () => {
      renderWithRouter(<BuyButton />);
      const button = screen.getByRole("link");
      button.focus();
      expect(document.activeElement).toBe(button);
    });

    it("has accessible name", () => {
      renderWithRouter(<BuyButton />);
      expect(
        screen.getByRole("link", { name: /buy license/i }),
      ).toBeInTheDocument();
    });

    it("custom children become accessible name", () => {
      renderWithRouter(<BuyButton>Get Full Version</BuyButton>);
      expect(
        screen.getByRole("link", { name: /get full version/i }),
      ).toBeInTheDocument();
    });
  });
});

describe("Stripe cutover", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });
  it("retries the same UUID with the first-party cookie and only the mapped offering", async () => {
    vi.stubEnv("VITE_CHECKOUT_PROVIDER", "stripe");
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({ url: "https://untrusted.invalid/checkout" }),
      );
    vi.stubGlobal("fetch", fetcher);
    renderWithRouter(<BuyButton />);
    const buy = screen.getByRole("button", { name: /buy license/i });
    fireEvent.click(buy);
    await screen.findByRole("alert");
    fireEvent.click(buy);
    await screen.findByRole("alert");
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, opts] = fetcher.mock.calls[0]!;
    expect(url).toBe("/v1/checkout/sessions");
    expect(opts).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      body: JSON.stringify({ offering: "desktop-v1-perpetual" }),
    });
    const id = opts.headers["Idempotency-Key"];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(fetcher.mock.calls[1]![1].headers["Idempotency-Key"]).toBe(id);
    expect(window.open).not.toHaveBeenCalled();
  });
});
