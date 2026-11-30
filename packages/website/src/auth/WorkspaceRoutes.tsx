import { lazy } from "react";
import { Routes, Route } from "react-router-dom";
import ProtectedRoute from "./ProtectedRoute";

const SignInPage = lazy(() => import("../pages/auth/SignInPage"));
const AdminLayout = lazy(() => import("../pages/admin/AdminLayout"));
const AffiliateLayout = lazy(
  () => import("../pages/affiliate/AffiliateLayout"),
);
const AdminDashboardPage = lazy(
  () => import("../pages/admin/AdminDashboardPage"),
);
const AffiliateDashboardPage = lazy(
  () => import("../pages/affiliate/AffiliateDashboardPage"),
);

export default function WorkspaceRoutes() {
  const missing = <h1>Page not found</h1>;
  return (
    <Routes>
      <Route path="sign-in/*" element={<SignInPage />} />
      <Route element={<ProtectedRoute role="admin" />}>
        <Route path="admin" element={<AdminLayout />}>
          <Route index element={<AdminDashboardPage />} />
          <Route path="*" element={missing} />
        </Route>
      </Route>
      <Route element={<ProtectedRoute role="affiliate" />}>
        <Route path="affiliate" element={<AffiliateLayout />}>
          <Route index element={<AffiliateDashboardPage />} />
          <Route path="*" element={missing} />
        </Route>
      </Route>
    </Routes>
  );
}
