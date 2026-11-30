import { useLayoutEffect } from "react";
import { Button } from "../ui/button";

// The caller owns the modal. Finishing its lifetime also discards the secret.
export default function KeyRevealDialog({
  value,
  onClose,
}: {
  value: string;
  onClose: () => void;
}) {
  useLayoutEffect(() => {
    const timer = window.setTimeout(onClose, 30_000);
    return () => window.clearTimeout(timer);
  }, [onClose]);
  return (
    <>
      <p>This value will be hidden in 30 seconds.</p>
      <p className="support-secret" aria-live="polite">
        {value}
      </p>
      <Button autoFocus onClick={onClose}>
        Close
      </Button>
    </>
  );
}
