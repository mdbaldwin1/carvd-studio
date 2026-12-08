import { afterEach, expect, it, vi } from "vitest";
import { currentAttempt, readCheckoutStatus, startCheckout } from "./checkout";
afterEach(() => {
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});
it("keeps a settled checkout readable on reload while starting a new purchase with a fresh UUID", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockResolvedValueOnce(Response.json({ status: "fulfilled" }))
    .mockResolvedValueOnce(new Response("", { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(startCheckout()).rejects.toThrow();
  const first = currentAttempt()!;
  expect(
    await readCheckoutStatus(first, new window.AbortController().signal),
  ).toBe("fulfilled");
  expect(currentAttempt()).toBe(first);
  await expect(startCheckout()).rejects.toThrow();
  expect(fetcher.mock.calls[2]?.[1].headers["Idempotency-Key"]).not.toBe(first);
});
it.each(["observe", null])(
  "preserves the original attempt on a checkout conflict (%s)",
  async (action) => {
    const headers: Record<string, string> = {};
    if (action) headers["Carvd-Checkout-Action"] = action;
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 409, headers }));
    vi.stubGlobal("fetch", fetcher);
    await startCheckout();
    expect(currentAttempt()).toBe(
      fetcher.mock.calls[0]![1].headers["Idempotency-Key"],
    );
  },
);
it("allows another attempt only after a safe restart response", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(null, {
        status: 409,
        headers: { "Carvd-Checkout-Action": "restart" },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(startCheckout()).rejects.toThrow();
  await expect(startCheckout()).rejects.toThrow();
  expect(fetcher.mock.calls[1]![1].headers["Idempotency-Key"]).not.toBe(
    fetcher.mock.calls[0]![1].headers["Idempotency-Key"],
  );
});

it("ignores a delayed response for a superseded attempt", async () => {
  let release!: (res: Response) => void;
  const deferred = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const restart = () =>
    new Response(null, {
      status: 409,
      headers: { "Carvd-Checkout-Action": "restart" },
    });
  const fetcher = vi
    .fn()
    .mockReturnValueOnce(deferred)
    .mockResolvedValueOnce(restart())
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  const first = startCheckout().catch(() => {});
  await expect(startCheckout()).rejects.toThrow();
  await expect(startCheckout()).rejects.toThrow();
  const replacement = currentAttempt()!;
  release(restart());
  await first;
  expect(currentAttempt()).toBe(replacement);
});

it.each(["getItem", "setItem"] as const)(
  "retains a page-local checkout when storage %s fails",
  async (method) => {
    vi.resetModules();
    const checkout = await import("./checkout");
    const unavailable = vi
      .spyOn(window.Storage.prototype, method)
      .mockImplementation(() => {
        throw new Error("Storage unavailable");
      });
    try {
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(Response.json({ status: "fulfilled" }))
        .mockResolvedValueOnce(new Response(null, { status: 503 }));
      vi.stubGlobal("fetch", fetcher);
      await expect(checkout.startCheckout()).rejects.toThrow(
        "checkout_unavailable",
      );
      const attempt = checkout.currentAttempt()!;
      expect(attempt).toMatch(/^[a-f0-9-]{36}$/);
      await expect(checkout.startCheckout()).rejects.toThrow(
        "checkout_unavailable",
      );
      expect(fetcher.mock.calls[1]![1].headers["Idempotency-Key"]).toBe(
        attempt,
      );
      expect(
        await checkout.readCheckoutStatus(
          attempt,
          new window.AbortController().signal,
        ),
      ).toBe("fulfilled");
      expect(checkout.currentAttempt()).toBe(attempt);
      await expect(checkout.startCheckout()).rejects.toThrow(
        "checkout_unavailable",
      );
      expect(checkout.currentAttempt()).not.toBe(attempt);
    } finally {
      unavailable.mockRestore();
    }
  },
);
