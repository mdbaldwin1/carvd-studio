import { useRef, useState } from "react";
import { startCheckout } from "../api/checkout";
import { Button } from "@/components/ui/button";
import { getCheckoutUrl } from "../utils/lemonSqueezy";
import { cn } from "@/lib/utils";
import { websiteAnalytics } from "../analytics/analytics";

interface BuyButtonProps {
  className?: string;
  children?: React.ReactNode;
  size?: "sm" | "default" | "lg" | "icon";
  location?: string;
}

export default function BuyButton({
  className,
  children,
  size = "lg",
  location = "pricing-card",
}: BuyButtonProps) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);
  const capture = () => {
    try {
      websiteAnalytics.capture("checkout_started", {
        product: "desktop_license",
        location,
      });
    } catch {
      // Analytics failures must not interrupt checkout navigation.
    }
  };
  if (import.meta.env.VITE_CHECKOUT_PROVIDER === "stripe") {
    async function checkout() {
      if (active.current) return;
      active.current = true;
      setBusy(true);
      setFailed(false);
      capture();
      try {
        await startCheckout();
      } catch {
        setFailed(true);
      } finally {
        active.current = false;
        setBusy(false);
      }
    }
    return (
      <>
        <Button
          type="button"
          size={size}
          className={cn(className)}
          disabled={busy}
          onClick={checkout}
        >
          {busy ? "Opening checkout…" : children || "Buy License - $99.99"}
        </Button>
        {failed && (
          <p role="alert">
            Checkout couldn’t open. Try the purchase button again or{" "}
            <a href="/support">contact support</a>.
          </p>
        )}
      </>
    );
  }
  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    const url = getCheckoutUrl();
    if (url === "/pricing") return;
    e.preventDefault();
    capture();
    window.open(url, "_blank");
  };

  return (
    <Button asChild size={size} className={cn(className)}>
      <a href="/pricing" onClick={handleClick}>
        {children || `Buy License - $99.99`}
      </a>
    </Button>
  );
}
