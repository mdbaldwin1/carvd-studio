const storageKey = "carvd.checkout.attempt";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
let memoryAttempt: string | null = null;
let storageAvailable = true;

function readAttempt() {
  if (storageAvailable) {
    try {
      memoryAttempt = window.sessionStorage.getItem(storageKey);
    } catch {
      storageAvailable = false;
    }
  }
  return memoryAttempt;
}
function writeAttempt(value: string | null) {
  memoryAttempt = value;
  if (storageAvailable) {
    try {
      if (value === null) window.sessionStorage.removeItem(storageKey);
      else window.sessionStorage.setItem(storageKey, value);
    } catch {
      storageAvailable = false;
    }
  }
}
export function currentAttempt() {
  const value = readAttempt()?.replace(/^settled:/, "");
  return value && uuid.test(value) ? value : null;
}
export async function startCheckout() {
  const previous = readAttempt();
  const key =
    previous && uuid.test(previous) ? previous : window.crypto.randomUUID();
  writeAttempt(key);
  const response = await fetch("/v1/checkout/sessions", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ offering: "desktop-v1-perpetual" }),
    signal: window.AbortSignal.timeout(15000),
  });
  if (readAttempt() !== key) return;
  if (response.status === 409) {
    if (response.headers.get("Carvd-Checkout-Action") === "restart") {
      writeAttempt(null);
      throw new Error("checkout_expired");
    }
    window.location.assign("/checkout/success");
    return;
  }
  if (!response.ok) throw new Error("checkout_unavailable");
  const { url } = await response.json();
  const hosted = new URL(url);
  if (
    hosted.origin !== "https://checkout.stripe.com" ||
    hosted.username ||
    hosted.password
  )
    throw new Error("checkout_unavailable");
  window.location.assign(hosted.href);
}
export async function readCheckoutStatus(
  key: string,
  signal: InstanceType<typeof window.AbortSignal>,
): Promise<"pending" | "failed" | "fulfilled"> {
  const response = await fetch("/v1/checkout/status", {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers: { "Idempotency-Key": key },
    signal: window.AbortSignal.any([signal, window.AbortSignal.timeout(8000)]),
  });
  if (!response.ok) throw new Error("status_unavailable");
  const { status } = await response.json();
  if (status !== "pending" && status !== "failed" && status !== "fulfilled")
    throw new Error("status_unavailable");
  if (status !== "pending" && readAttempt() === key)
    writeAttempt("settled:" + key);
  return status;
}
