import { lazy, Suspense, useLayoutEffect, useState } from "react";
import { BrowserRouter, useLocation } from "react-router-dom";
import { isProtectedPath } from "./analytics/route-privacy";

import ReferralCapture from "./referrals/ReferralCapture";

const PublicRoutes = lazy(() => import("./PublicRoutes"));
const WorkspaceRoutes = lazy(() => import("./auth/WorkspaceRoutes"));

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
        <WorkspaceRoutes />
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
