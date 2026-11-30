import { useEffect } from "react";
import { clearAttempt } from "../api/checkout";
export default function CheckoutCancelPage() {
  useEffect(() => clearAttempt(), []);
  return (
    <main className="account-panel">
      <h1>Checkout canceled</h1>
      <p>You left checkout. You can return to pricing whenever you’re ready.</p>
      <a href="/pricing">Return to pricing</a>
    </main>
  );
}
