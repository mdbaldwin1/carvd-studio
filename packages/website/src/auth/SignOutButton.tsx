import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "../components/ui/button";
import { authClient } from "./auth-client";

export const signOutStartedEvent = "carvd:sign-out-started";

export default function SignOutButton() {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const navigate = useNavigate();
  async function signOut() {
    window.dispatchEvent(new window.Event(signOutStartedEvent));
    setPending(true);
    setFailed(false);
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error();
      navigate("/sign-in", { replace: true });
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <Button variant="outline" disabled={pending} onClick={signOut}>
        Sign out
      </Button>
      {failed && <p role="alert">Sign-out failed. Please try again.</p>}
    </>
  );
}
