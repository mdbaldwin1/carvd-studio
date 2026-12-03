import { useState, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import { authClient } from "../../auth/auth-client";
import { Button } from "../../components/ui/button";

type Enrollment = { totpURI: string; backupCodes: string[] };

export default function SecurityPage() {
  const session = authClient.useSession();
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [complete, setComplete] = useState(false);
  const enabled = complete || session.data?.user.twoFactorEnabled === true;

  async function enable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    setPending(true);
    setError("");
    try {
      const response = await authClient.twoFactor.enable({ password });
      if (response.error || !response.data || response.data.method !== "totp")
        throw new Error();
      form.reset();
      setEnrollment(response.data);
    } catch {
      setError(
        "Authenticator setup could not start. Check your password and try again.",
      );
    } finally {
      setPending(false);
    }
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const code = String(new FormData(event.currentTarget).get("code") ?? "");
    setPending(true);
    setError("");
    try {
      const response = await authClient.twoFactor.verifyTotp({ code });
      if (response.error) throw new Error();
      setEnrollment(null);
      setComplete(true);
    } catch {
      setError(
        "The authenticator code could not be verified. Please try again.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <h1>Security</h1>
      <section
        className="support-section"
        aria-labelledby="authenticator-title"
      >
        <h2 id="authenticator-title">Authenticator</h2>
        {enabled ? (
          <p role="status">Two-factor authentication is enabled.</p>
        ) : enrollment ? (
          <>
            <p>
              Scan this code with your authenticator, or enter the setup URI
              manually. Save the backup codes somewhere private before
              verifying.
            </p>
            <div aria-label="Authenticator QR code">
              <QRCodeSVG
                value={enrollment.totpURI}
                size={192}
                title="Carvd Studio authenticator setup"
              />
            </div>
            <p className="break-all">{enrollment.totpURI}</p>
            <h3>Backup codes</h3>
            {enrollment.backupCodes.length ? (
              <ul>
                {enrollment.backupCodes.map((code) => (
                  <li key={code}>
                    <code>{code}</code>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No backup codes were returned.</p>
            )}
            <form onSubmit={verify}>
              <label>
                Authenticator code
                <input
                  name="code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  minLength={6}
                  maxLength={6}
                  required
                />
              </label>
              <Button type="submit" disabled={pending}>
                Verify authenticator
              </Button>
            </form>
          </>
        ) : (
          <form onSubmit={enable}>
            <p>
              Confirm your current password to create an authenticator setup.
            </p>
            <label>
              Current password
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                required
              />
            </label>
            <Button type="submit" disabled={pending}>
              Set up authenticator
            </Button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </>
  );
}
