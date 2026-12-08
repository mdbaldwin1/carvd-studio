# Administrator TOTP Enrollment Design

## Intent

Give a signed-in Carvd Studio administrator a safe, first-party way to enroll the authenticator that production already requires for sensitive commands.

## Goals

- Add an **Administration → Security** page.
- Require the administrator's current password before Better Auth creates a TOTP enrollment.
- Show the authenticator URI and one-time backup codes only in the live browser state.
- Require a valid TOTP code to finish enrollment and establish recent verification.
- Provide clear, non-sensitive errors and preserve the existing protected workspace boundary.

## Non-goals

- TOTP disablement, authenticator replacement, or backup-code regeneration.
- Persisting enrollment material in website storage or application logs.
- Changing the Better Auth API or database schema.

## Approach

Use the existing `twoFactorClient()` methods directly from a new React page inside the administrator workspace. This keeps password, TOTP URI, backup codes, and verification codes on the same-origin browser-to-API path already used by sign-in. A server-side wrapper would duplicate Better Auth's security boundary, while a command-line-only flow would leave every future administrator without a usable enrollment path.

## UX and security

The page begins with a password form. Successful enablement replaces it with the authenticator URI, backup-code list, and a six-digit verification form. Successful verification removes all enrollment material from component state and shows a completion message. The page never writes these values to URLs, analytics, logs, or persistent browser storage.
