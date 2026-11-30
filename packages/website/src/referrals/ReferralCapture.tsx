import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
  const loc = useLocation(),
    navigate = useNavigate();
  const capture = hasReferral(loc);
  const [startedWithReferral] = useState(capture);
  const exchange = useRef<{ key: string; finished: Promise<unknown> } | null>(
    null,
  );
  useLayoutEffect(() => {
    if (!capture) return;
    if (!startedWithReferral) {
      window.location.reload();
      return;
    }
    const query = new URLSearchParams(loc.search),
      fragment = new URLSearchParams(loc.hash.slice(1));
    const codes = [...query.getAll("ref"), ...fragment.getAll("ref")];
    query.delete("ref");
    const cleanedHash = fragment.has("ref") ? "" : loc.hash;
    const clean =
      loc.pathname + (query.size ? "?" + query.toString() : "") + cleanedHash;
    window.history.replaceState(window.history.state, "", clean);
    if (exchange.current?.key !== loc.key) {
      const code = codes.length === 1 ? codes[0] : "";
      const eligible =
        /^\/(?:pricing\/?)?$/i.test(loc.pathname) &&
        /^[a-zA-Z0-9_-]{1,64}$/.test(code);
      const finished = eligible
        ? apiRequest("/v1/referrals/exchange", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code }),
            signal: window.AbortSignal.timeout(2500),
          }).catch(() => undefined)
        : Promise.resolve();
      exchange.current = { key: loc.key, finished };
    }
    let current = true;
    void exchange.current.finished.then(() => {
      if (current) void navigate(clean, { replace: true });
    });
    return () => {
      current = false;
    };
  }, [capture, startedWithReferral, loc, navigate]);
  return capture ? (
    <main aria-busy="true">Opening Carvd Studio…</main>
  ) : (
    children(!startedWithReferral)
  );
}
