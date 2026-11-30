import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { apiRequest } from "../api/request";
import { hasReferral } from "../analytics/route-privacy";

// A referral document stays uninstrumented even after its address is cleaned.
// Performance entries and vendor referral tracking can retain the original URL.
export default function ReferralCapture({
  children,
}: {
  children: (metrics: boolean) => ReactNode;
}) {
  const location = useLocation(),
    navigate = useNavigate();
  const capture = hasReferral(location);
  const [startedWithReferral] = useState(capture);
  const [pending, setPending] = useState(false);
  const latest = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (!capture) return;
    if (!startedWithReferral) {
      window.location.reload();
      return;
    }
    // Consume the actual address once. Native fragment entries can reuse a router
    // key; StrictMode can run this effect twice for the very same entry.
    const url = new URL(window.location.href);
    if (!hasReferral(url)) return;
    const fragment = new URLSearchParams(url.hash.slice(1));
    const codes = [
      ...url.searchParams.getAll("ref"),
      ...fragment.getAll("ref"),
    ];
    url.searchParams.delete("ref");
    if (fragment.has("ref")) url.hash = "";
    const clean = url.pathname + url.search + url.hash;
    void navigate(clean, { replace: true });
    const code = codes.length === 1 ? codes[0] : "";
    if (
      !/^\/(?:pricing\/?)?$/i.test(url.pathname) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(code)
    )
      return;
    // Complete earlier exchanges first so a slower Set-Cookie response cannot
    // overwrite the newest eligible click. Invalid exchanges preserve that cookie.
    const exchange = async () => {
      try {
        await apiRequest("/v1/referrals/exchange", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
          signal: window.AbortSignal.timeout(2500),
        });
      } catch {
        /* A failed referral must still open the purchase path. */
      }
    };
    const request = latest.current ? latest.current.then(exchange) : exchange();
    latest.current = request;
    setPending(true);
    void request.then(() => {
      if (latest.current === request) {
        latest.current = null;
        setPending(false);
      }
    });
  }, [capture, startedWithReferral, location, navigate]);
  return capture || pending ? (
    <main aria-busy="true">Opening Carvd Studio…</main>
  ) : (
    children(!startedWithReferral)
  );
}
