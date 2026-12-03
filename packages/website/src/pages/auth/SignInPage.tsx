import { useLayoutEffect, useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import type { MailAction } from "../../App";
import { apiRequest } from "../../api/request";
import { authClient } from "../../auth/auth-client";
import { AccessUnavailable, workspaceFor } from "../../auth/ProtectedRoute";

type Mode =
  | "register"
  | "signIn"
  | "forgot"
  | "reset"
  | "totp"
  | "session"
  | "verify";
const titles = {
  register: "Create an account",
  signIn: "Sign in",
  forgot: "Forgot password",
  reset: "Reset password",
  totp: "Verify your sign-in",
  session: "Verify your session",
  verify: "Confirm your email address",
};
const actions = {
  register: "Register",
  signIn: "Sign in",
  forgot: "Send reset link",
  reset: "Reset password",
  totp: "Verify code",
  session: "Try again",
  verify: "Confirm my email",
};

export default function SignInPage({
  mailAction,
  clearMailAction,
}: {
  mailAction?: MailAction | null;
  clearMailAction?: () => void;
}) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const [token, setToken] = useState(() => mailAction?.token ?? null);
  const [mode, setMode] = useState<Mode>(
    () =>
      mailAction?.kind ??
      (params.has("error") || params.has("token") ? "forgot" : "signIn"),
  );
  const [error, setError] = useState(
    params.has("error") || params.has("token")
      ? "This reset link is invalid or has expired. Request another link."
      : "",
  );
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const session = authClient.useSession();
  useLayoutEffect(() => {
    clearMailAction?.();
    if (search) navigate("/sign-in", { replace: true });
  }, [search, navigate, clearMailAction]);
  function changeMode(next: Mode) {
    setToken(null);
    setMode(next);
    setError("");
    setMessage("");
  }
  async function checkSession() {
    changeMode("session");
    // Better Auth reports refresh failures through useSession, and resolves refetch().
    await session.refetch();
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    setMessage("");
    const fields = new FormData(event.currentTarget);
    const field = (key: string) => String(fields.get(key) ?? "");
    try {
      switch (mode) {
        case "verify": {
          if (!token) throw new Error();
          await apiRequest("/v1/auth/confirm-email", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token }),
          });
          changeMode("signIn");
          setMessage("Email verified. Sign in to continue.");
          break;
        }
        case "register": {
          const result = await authClient.signUp.email({
            name: field("name"),
            email: field("email"),
            password: field("password"),
          });
          if (result.error) throw new Error();
          changeMode("signIn");
          setMessage(
            "Check your email to verify the account, then sign in with your invited address.",
          );
          break;
        }
        case "forgot": {
          const response = await authClient.requestPasswordReset({
            email: field("email"),
            redirectTo: window.location.origin + "/sign-in",
          });
          if (response.error) throw new Error();
          setMessage(
            "If an account exists for that email, you’ll receive a reset link.",
          );
          break;
        }
        case "reset": {
          if (!token) throw new Error();
          const response = await authClient.resetPassword({
            token,
            newPassword: field("password"),
          });
          if (response.error) throw new Error();
          changeMode("signIn");
          setMessage("Password updated. Sign in with your new password.");
          break;
        }
        case "session":
          await checkSession();
          break;
        case "totp": {
          const response = await authClient.twoFactor.verifyTotp({
            code: field("code"),
          });
          if (response.error) throw new Error();
          await checkSession();
          break;
        }
        case "signIn": {
          const response = await authClient.signIn.email({
            email: field("email"),
            password: field("password"),
          });
          if (response.error) throw new Error();
          if (
            "twoFactorRedirect" in response.data &&
            response.data.twoFactorRedirect
          )
            changeMode("totp");
          else await checkSession();
          break;
        }
      }
    } catch {
      setError(
        {
          verify:
            "The verification link could not be confirmed. Sign in again to request a fresh email.",
          register:
            "Registration could not be confirmed. Check your email or try again.",
          signIn:
            "Sign-in failed. Check your credentials and look for a verification email if your account is new.",
          forgot: "The reset request failed. Please try again.",
          reset:
            "The password could not be reset. You can request another reset link.",
          totp: "Could not verify that code. Please try again.",
          session: "Your session could not be verified.",
        }[mode],
      );
    } finally {
      setPending(false);
    }
  }
  const checkingSession = pending || session.isPending || session.isRefetching;
  if (
    (mode === "signIn" || (mode === "session" && !checkingSession)) &&
    !session.error &&
    session.data
  ) {
    const workspace = session.data.user && workspaceFor(session.data.user);
    if (
      session.data.user?.role === "customer" &&
      session.data.user.emailVerified === true &&
      session.data.user.suspended === false
    )
      return <Navigate to="/affiliate/invitation" replace />;
    return workspace ? (
      <Navigate to={"/" + workspace} replace />
    ) : (
      <AccessUnavailable />
    );
  }
  return (
    <main className="account-panel">
      <title>{titles[mode] + " | Carvd Studio"}</title>
      <img
        src="/branding/CarvdStudio-Horizontal-WHT.svg"
        width="166"
        height="42"
        alt="Carvd Studio"
      />
      <Card className="account-card">
        <h1>{titles[mode]}</h1>
        <form key={mode} onSubmit={submit}>
          {mode === "verify" && (
            <p>
              Confirm only if you created this Carvd Studio account. If you did
              not register, close this page.
            </p>
          )}
          {mode === "register" && (
            <>
              <p>Use the email address on your affiliate invitation.</p>
              <label>
                Name
                <input
                  name="name"
                  autoComplete="name"
                  required
                  maxLength={100}
                />
              </label>
            </>
          )}
          {(mode === "signIn" || mode === "forgot" || mode === "register") && (
            <label>
              Email
              <input
                autoComplete="username"
                name="email"
                type="email"
                required
              />
            </label>
          )}
          {(mode === "signIn" || mode === "reset" || mode === "register") && (
            <label>
              {mode !== "signIn" ? "New password" : "Password"}
              <input
                name="password"
                type="password"
                autoComplete={
                  mode !== "signIn" ? "new-password" : "current-password"
                }
                minLength={mode !== "signIn" ? 8 : undefined}
                required
              />
            </label>
          )}
          {mode === "totp" && (
            <label>
              Authenticator code
              <input
                autoComplete="one-time-code"
                name="code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
              />
            </label>
          )}
          {mode === "session" &&
            (checkingSession ? (
              <p role="status">Checking your session…</p>
            ) : (
              <p role="alert">
                Your session could not be verified. Try again to open your
                workspace.
              </p>
            ))}
          <Button
            disabled={pending || (mode === "session" && checkingSession)}
            type="submit"
          >
            {actions[mode]}
          </Button>
        </form>
        {message && <p role="status">{message}</p>}
        {error && mode !== "session" && <p role="alert">{error}</p>}
        {(mode === "signIn" || mode === "reset") && (
          <Button
            disabled={pending}
            variant="link"
            onClick={() => changeMode("forgot")}
          >
            Forgot password?
          </Button>
        )}
        {mode === "signIn" && (
          <Button
            variant="link"
            disabled={pending}
            onClick={() => changeMode("register")}
          >
            Create an account
          </Button>
        )}
        {mode !== "signIn" && (
          <Button
            disabled={pending}
            variant="link"
            onClick={() => changeMode("signIn")}
          >
            Back to sign in
          </Button>
        )}
      </Card>
    </main>
  );
}
