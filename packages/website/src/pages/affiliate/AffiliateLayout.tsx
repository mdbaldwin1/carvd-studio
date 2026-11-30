import { useLayoutEffect, useState } from "react";
import WorkspaceLayout from "../../auth/WorkspaceLayout";
import SignOutButton from "../../auth/SignOutButton";
import { memberAccessDenied } from "../../api/affiliates";
export default function AffiliateLayout() {
  const [denied, setDenied] = useState(false);
  useLayoutEffect(() => {
    const deny = () => setDenied(true);
    window.addEventListener(memberAccessDenied, deny);
    return () => window.removeEventListener(memberAccessDenied, deny);
  }, []);
  return denied ? (
    <main className="account-panel">
      <h1>Affiliate session unavailable</h1>
      <p role="alert">Check your session to continue.</p>
      <a href="/sign-in">Check session</a>
      <SignOutButton />
    </main>
  ) : (
    <WorkspaceLayout role="affiliate" title="Affiliate portal" />
  );
}
