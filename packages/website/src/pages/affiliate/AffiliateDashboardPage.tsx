import { authClient } from "../../auth/auth-client";
export default function AffiliateDashboardPage() {
  const { data } = authClient.useSession();
  return (
    <>
      <h1>Affiliate overview</h1>
      <p>
        {data?.user.suspended
          ? "Your membership is suspended."
          : "Your affiliate membership is active."}
      </p>
    </>
  );
}
