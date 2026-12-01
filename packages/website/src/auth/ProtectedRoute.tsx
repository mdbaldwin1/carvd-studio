import { useLayoutEffect, useState } from "react";
import { Navigate, Outlet } from "react-router-dom";
import { Button } from "../components/ui/button";
import { authClient } from "./auth-client";
import SignOutButton from "./SignOutButton";
import AffiliateAccessBoundary from "./AffiliateAccessBoundary";

export type WorkspaceRole = "admin" | "affiliate";
export function workspaceFor(user: {
  role: string;
  emailVerified: boolean;
  suspended: boolean;
}): WorkspaceRole | null {
  if (user.emailVerified !== true || typeof user.suspended !== "boolean")
    return null;
  if (user.role === "admin" && !user.suspended) return "admin";
  if (user.role === "affiliate") return "affiliate";
  return null;
}
export function AccessUnavailable() {
  return (
    <main className="account-panel">
      <h1>Access unavailable</h1>
      <p>This account does not have access to this workspace.</p>
      <SignOutButton />
    </main>
  );
}
export default function ProtectedRoute({
  role,
}: {
  role: WorkspaceRole | "invitee";
}) {
  const { data, error, isPending, isRefetching, refetch } =
    authClient.useSession();
  const [wasVerified, setWasVerified] = useState(false);
  // Better Auth clears the error at retry start while retaining stale data.
  // Preserve an open workspace only across healthy background revalidation.
  useLayoutEffect(() => {
    if (error || !data) setWasVerified(false);
    else if (!isPending && !isRefetching) setWasVerified(true);
  }, [data, error, isPending, isRefetching]);
  if (error)
    return (
      <main className="account-panel">
        <p role="alert">Your session could not be verified.</p>
        <Button onClick={() => void refetch()}>Try again</Button>
      </main>
    );
  if (isPending || (isRefetching && !wasVerified))
    return (
      <main className="account-panel" aria-busy="true">
        Checking your session…
      </main>
    );
  if (!data) return <Navigate to="/sign-in" replace />;
  const invitee =
    data.user?.role === "customer" &&
    data.user.emailVerified === true &&
    data.user.suspended === false;
  if (role === "affiliate" && invitee)
    return <Navigate to="/affiliate/invitation" replace />;
  if (
    role === "invitee" &&
    data.user &&
    workspaceFor(data.user) === "affiliate"
  )
    return <Navigate to="/affiliate/program" replace />;
  if (
    !data.user ||
    (role === "invitee" ? !invitee : workspaceFor(data.user) !== role)
  )
    return <AccessUnavailable />;
  const sessionKey = JSON.stringify([data.user.id, data.session?.id]);
  return role === "admin" ? (
    <Outlet key={sessionKey} />
  ) : (
    <AffiliateAccessBoundary key={sessionKey}>
      <Outlet />
    </AffiliateAccessBoundary>
  );
}
