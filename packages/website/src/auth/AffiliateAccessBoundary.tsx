import { useLayoutEffect, useState, type ReactNode } from "react";
import { memberAccessDenied } from "../api/affiliates";
import SignOutButton from "./SignOutButton";

export default function AffiliateAccessBoundary({
  children,
}: {
  children: ReactNode;
}) {
  const [state, setState] = useState<"open" | "denied" | "recheck">("open");
  useLayoutEffect(() => {
    const deny = (event: InstanceType<typeof window.Event>) =>
      setState(
        event instanceof window.CustomEvent && event.detail === "recheck"
          ? "recheck"
          : "denied",
      );
    window.addEventListener(memberAccessDenied, deny);
    return () => window.removeEventListener(memberAccessDenied, deny);
  }, []);
  useLayoutEffect(() => {
    // Claim refusal can mean the agreement changed or access was lost. The private
    // tree has already unmounted. Re-enter through a fresh session and offer read.
    if (state === "recheck") window.location.replace(window.location.pathname);
  }, [state]);
  if (state === "open") return children;
  return (
    <main className="account-panel">
      <h1>
        {state === "recheck"
          ? "Checking affiliate access"
          : "Affiliate session unavailable"}
      </h1>
      {state === "recheck" ? (
        <p role="status">Checking your session and the current agreement…</p>
      ) : (
        <p role="alert">Check your session to continue.</p>
      )}
      <a href="/sign-in">Check session</a>
      <SignOutButton />
    </main>
  );
}
