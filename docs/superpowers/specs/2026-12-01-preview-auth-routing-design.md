# Preview Authentication Routing Design

## Intent

Preview account email links must open the preview website and complete authentication against the isolated preview API without disabling Vercel Deployment Protection. Production behavior and production data are out of scope.

## Approaches

- Disable API preview protection: rejected because it makes the isolated backend publicly reachable.
- Use a long-lived automation bypass secret: rejected because it creates another credential to store and rotate.
- Use a website function with Vercel's short-lived OIDC identity: selected because the API can trust only the website project and only Preview-to-Preview traffic.

## Design

In Preview, `/v1/*` rewrites to a website Edge Function. The function validates the configured HTTPS API origin, obtains the website deployment's short-lived OIDC token, strips caller-controlled proxy and Vercel authentication headers, and forwards the request to the matching API path with `x-vercel-trusted-oidc-idp-token`. It streams the API response back so host-only authentication cookies remain scoped to the website. Production retains the existing direct `/v1/*` rewrite.

The API project has one Trusted Sources rule: `carvd-studio-website` Preview tokens may access `carvd-studio-api` Preview. No Production or Development access is granted.

## Safety and failure behavior

- Missing or invalid upstream configuration fails closed with `503`.
- A missing OIDC token fails closed with `503`.
- `CONNECT` and `TRACE` are rejected.
- Caller-supplied Vercel, forwarding, host, and hop-by-hop headers are never forwarded.
- Upstream network failures return `502` without leaking internal details.
