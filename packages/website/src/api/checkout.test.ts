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
