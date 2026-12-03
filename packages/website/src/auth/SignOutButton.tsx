import {
  createContext,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "react-router-dom";
import { flushSync } from "react-dom";
import { Button } from "../components/ui/button";
import { authClient } from "./auth-client";

const SignOutContext = createContext<(() => void) | undefined>(undefined);

export function SignOutBoundary({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<"idle" | "pending" | "failed">("idle");
  const started = useRef(false);
  const { pathname } = useLocation();

  async function signOut() {
    if (started.current) return;
    started.current = true;
    // Remove the entire route tree and abort its pending commands before starting sign-out.
    flushSync(() => setStatus("pending"));
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error();
      window.location.replace("/sign-in");
    } catch {
      setStatus("failed");
    }
  }

  if (status === "pending")
    return (
      <main className="account-panel" aria-busy="true">
        <p role="status">Signing out…</p>
      </main>
    );
  if (status === "failed")
    return (
      <main className="account-panel">
        <h1>Check your session</h1>
        <p role="alert">
          Sign-out could not be confirmed. Check your session before continuing.
        </p>
        {/* A new document discards the old auth client and requires a fresh server session check. */}
        <a href={pathname}>Check session</a>
      </main>
    );
  return (
    <SignOutContext.Provider value={signOut}>
      {children}
    </SignOutContext.Provider>
  );
}
export default function SignOutButton() {
  const signOut = useContext(SignOutContext);
  return (
    <Button variant="outline" onClick={signOut}>
      Sign out
    </Button>
  );
}
