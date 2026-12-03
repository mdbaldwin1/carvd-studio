import type { MailAction } from "../App";
import { lazy } from "react";
import { Routes, Route } from "react-router-dom";
import ProtectedRoute from "./ProtectedRoute";
import { SignOutBoundary } from "./SignOutButton";

const CheckoutSuccessPage = lazy(() => import("../pages/CheckoutSuccessPage"));
const CheckoutCancelPage = lazy(() => import("../pages/CheckoutCancelPage"));
const SignInPage = lazy(() => import("../pages/auth/SignInPage"));
const AdminLayout = lazy(() => import("../pages/admin/AdminLayout"));
const AffiliateLayout = lazy(
  () => import("../pages/affiliate/AffiliateLayout"),
);
const AdminDashboardPage = lazy(
  () => import("../pages/admin/AdminDashboardPage"),
);
const CustomersPage = lazy(() => import("../pages/admin/CustomersPage"));
const CustomerDetailPage = lazy(
  () => import("../pages/admin/CustomerDetailPage"),
);
const LicensesPage = lazy(() => import("../pages/admin/LicensesPage"));
const AuditPage = lazy(() => import("../pages/admin/AuditPage"));
const SecurityPage = lazy(() => import("../pages/admin/SecurityPage"));
const AffiliateDashboardPage = lazy(
  () => import("../pages/affiliate/AffiliateDashboardPage"),
);

const AffiliateProgramPage = lazy(
  () => import("../pages/affiliate/AffiliateProgramPage"),
);
const AffiliateSalesPage = lazy(
  () => import("../pages/affiliate/AffiliateSalesPage"),
);
const AffiliatePayoutsPage = lazy(
  () => import("../pages/affiliate/AffiliatePayoutsPage"),
);
const AffiliatesPage = lazy(() => import("../pages/admin/AffiliatesPage"));
const AffiliateDetailPage = lazy(
  () => import("../pages/admin/AffiliateDetailPage"),
);
const CommissionsPage = lazy(() => import("../pages/admin/CommissionsPage"));
export default function WorkspaceRoutes({
  mailAction,
  clearMailAction,
}: { mailAction?: MailAction | null; clearMailAction?: () => void } = {}) {
  const missing = <h1>Page not found</h1>;
  return (
    <SignOutBoundary>
      <Routes>
        <Route path="checkout/success" element={<CheckoutSuccessPage />} />
        <Route path="checkout/cancel" element={<CheckoutCancelPage />} />
        <Route
          path="sign-in/*"
          element={
            <SignInPage
              mailAction={mailAction}
              clearMailAction={clearMailAction}
            />
          }
        />
        <Route element={<ProtectedRoute role="admin" />}>
          <Route path="admin" element={<AdminLayout />}>
            <Route index element={<AdminDashboardPage />} />
            <Route path="customers" element={<CustomersPage />} />
            <Route path="customers/:id" element={<CustomerDetailPage />} />
            <Route path="licenses" element={<LicensesPage />} />
            <Route path="affiliates" element={<AffiliatesPage />} />
            <Route path="affiliates/:id" element={<AffiliateDetailPage />} />
            <Route path="commissions" element={<CommissionsPage />} />
            <Route path="commissions/:id" element={<CommissionsPage />} />
            <Route path="audit" element={<AuditPage />} />
            <Route path="security" element={<SecurityPage />} />
            <Route path="*" element={missing} />
          </Route>
        </Route>
        <Route element={<ProtectedRoute role="invitee" />}>
          <Route
            path="affiliate/invitation"
            element={<AffiliateProgramPage invitee />}
          />
        </Route>
        <Route element={<ProtectedRoute role="affiliate" />}>
          <Route path="affiliate" element={<AffiliateLayout />}>
            <Route index element={<AffiliateDashboardPage />} />
            <Route path="program" element={<AffiliateProgramPage />} />
            <Route path="sales" element={<AffiliateSalesPage />} />
            <Route path="payouts" element={<AffiliatePayoutsPage />} />
            <Route path="*" element={missing} />
          </Route>
        </Route>
      </Routes>
    </SignOutBoundary>
  );
}
