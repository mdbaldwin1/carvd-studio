import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { BrowserRouter, useLocation, useNavigate } from "react-router-dom";
import { isProtectedPath } from "./analytics/route-privacy";

import ReferralCapture from "./referrals/ReferralCapture";

const PublicRoutes = lazy(() => import("./PublicRoutes"));
const WorkspaceRoutes = lazy(() => import("./auth/WorkspaceRoutes"));

export type MailAction = { kind: "reset" | "verify"; token: string };
function ProtectedDocument() {
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  const [mailAction, setMailAction] = useState<MailAction | null>(null);
  const clearMailAction = useCallback(() => setMailAction(null), []);
  const signIn = /^\/sign-in\/?$/i.test(pathname);
  useLayoutEffect(() => {
    if (!signIn) {
      setMailAction(null);
      return;
    }
    if (!hash) return;
    const fields = new URLSearchParams(hash.slice(1));
    const kind = fields.has("verify") ? "verify" : "reset";
    const token = fields.get(kind);
    setMailAction(
      token && /^[a-zA-Z0-9_-]{1,128}$/.test(token) ? { kind, token } : null,
    );
    window.history.replaceState(window.history.state, "", "/sign-in");
  }, [hash, signIn]);
  useEffect(() => {
    if (signIn && hash) void navigate("/sign-in", { replace: true });
  }, [hash, navigate, signIn]);
  // Scrub the current history entry before loading the account and auth-client chunks.
  if (signIn && hash) return null;
  return (
    <WorkspaceRoutes
      mailAction={mailAction}
      clearMailAction={clearMailAction}
    />
  );
}
function DocumentRoutes() {
  const { pathname } = useLocation();
  const protectedRoute = isProtectedPath(pathname);
  const [protectedDocument] = useState(protectedRoute);
  // Injected third-party scripts survive React unmounts. Never render private DOM
  // into a public document, including on history traversal or programmatic navigation.
  useLayoutEffect(() => {
    if (protectedRoute !== protectedDocument) window.location.reload();
  }, [protectedRoute, protectedDocument]);
  if (protectedRoute !== protectedDocument) return null;
  return (
    <Suspense fallback={<main aria-busy="true">Loading…</main>}>
      {protectedRoute ? (
        <ProtectedDocument />
      ) : (
        <ReferralCapture>
          {(metrics) => <PublicRoutes metrics={metrics} />}
        </ReferralCapture>
      )}
    </Suspense>
  );
}
export default function App() {
  return (
    <BrowserRouter>
      <DocumentRoutes />
    </BrowserRouter>
  );
}
