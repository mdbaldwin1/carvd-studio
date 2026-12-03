import { useEffect, useState } from "react";
import { currentAttempt, readCheckoutStatus } from "../api/checkout";
export default function CheckoutSuccessPage() {
  const [status, setStatus] = useState<
    "pending" | "failed" | "fulfilled" | "unknown"
  >("pending");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const attempt = currentAttempt();
    if (!attempt) {
      setStatus("unknown");
      return;
    }
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let reads = 0;
    async function poll(key: string) {
      reads++;
      try {
        const next = await readCheckoutStatus(key, abort.signal);
        if (abort.signal.aborted) return;
        setStatus(next);
        if (next !== "pending") return;
      } catch {
        if (abort.signal.aborted) return;
      }
      if (reads >= 10) setStatus("unknown");
      else timer = setTimeout(() => void poll(key), 2000);
    }
    setStatus("pending");
    void poll(attempt);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [refresh]);
  return (
    <main className="account-panel">
      <h1>Your checkout</h1>
      <p role="status">
        {
          {
            pending: "Checking your payment…",
            fulfilled:
              "Payment confirmed. Check your email for your Carvd Studio license key.",
            failed: "Your payment did not complete.",
            unknown:
              "We couldn’t confirm your payment in this tab. Check your email for a receipt before trying again.",
          }[status]
        }
      </p>
      {status === "unknown" && currentAttempt() && (
        <button onClick={() => setRefresh((value) => value + 1)}>
          Check again
        </button>
      )}
      {status === "failed" && (
        <a href="/checkout/cancel">Return to checkout options</a>
      )}
      <a href="/support">Contact support</a>
    </main>
  );
}
