import { useLayoutEffect, useState } from "react";
import WorkspaceLayout from "../../auth/WorkspaceLayout";
import SignOutButton from "../../auth/SignOutButton";
import { accessDeniedEvent } from "../../api/admin";
export default function AdminLayout() {
  const [denied, setDenied] = useState(false);
  useLayoutEffect(() => {
    const deny = () => setDenied(true);
    window.addEventListener(accessDeniedEvent, deny);
    return () => window.removeEventListener(accessDeniedEvent, deny);
  }, []);
  if (denied)
    return (
      <main className="account-panel">
        <h1>Administrator session unavailable</h1>
        <p role="alert">
          Your session expired or administrator access was denied. Sign in again
          to continue.
        </p>
        <a href="/sign-in">Sign in again</a>
        <SignOutButton />
      </main>
    );
  return <WorkspaceLayout role="admin" title="Administration" />;
}
