# Preview Authentication Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route protected preview website API calls to the isolated preview API using short-lived Vercel OIDC identity.

**Architecture:** Preview `/v1/*` requests enter a website Edge Function that forwards them to the configured API origin with the deployment OIDC token. Production keeps the direct rewrite.

**Tech Stack:** TypeScript, Vercel Edge Functions, `@vercel/oidc`, Vitest

**Spec:** `docs/superpowers/specs/2026-12-01-preview-auth-routing-design.md`

## Global Constraints

- Do not weaken Deployment Protection or expose a long-lived bypass secret.
- Keep Production routing unchanged.
- Preserve same-origin host-only authentication cookies.
- Never forward caller-controlled proxy or Vercel authentication headers.

## Review Focus

- Encoded or traversal-like proxy paths must remain under `/v1/`.
- Request bodies and query strings must survive forwarding.
- Multiple `Set-Cookie` response headers must survive the proxy.
- Caller-controlled forwarding and protection headers must be stripped.
- Missing configuration, token, and upstream connectivity must fail closed.

---

### Task 1: Protected Preview API Proxy

**Files:**

- Create: `packages/website/api/trusted-api/[...path].ts`
- Create: `packages/website/api/trusted-api/trusted-api.test.ts`
- Modify: `packages/website/vercel.ts`
- Modify: `packages/website/tests/workspaceHosting.test.ts`
- Modify: `packages/website/package.json`
- Modify: `package-lock.json`
- Modify: `packages/website/.env.example`
- Modify: `CHANGELOG.md`

**Interfaces:**

- Consumes: `CARVD_API_ORIGIN`, `VERCEL_ENV`, and `getVercelOidcToken()`.
- Produces: a Preview-only `/v1/:path*` rewrite to `/api/trusted-api/:path*` and a default Edge handler `(request: Request) => Promise<Response>`.

- [ ] **Step 1: Write failing routing and proxy tests**

Assert Preview selects the internal proxy while Production retains the direct HTTPS rewrite. Assert the handler preserves method, query, body, cookies, and `Set-Cookie`; adds the OIDC header; strips untrusted forwarding/protection headers; rejects unsafe methods; and fails closed for invalid configuration, missing tokens, and upstream failures.

- [ ] **Step 2: Run tests to verify RED**

Run: `npm test --workspace=@carvd/website -- --run packages/website/tests/workspaceHosting.test.ts packages/website/api/trusted-api/trusted-api.test.ts`

Expected: FAIL because the Preview rewrite and proxy handler do not exist.

- [ ] **Step 3: Implement the minimal proxy and Preview rewrite**

Use `getVercelOidcToken()` for each invocation, an exact HTTPS origin validator, a strict method allowlist, a stripped request-header copy, and a streamed response. Document the Preview environment behavior in `.env.example` and the user-visible fix in `CHANGELOG.md`.

- [ ] **Step 4: Run scoped checks**

Run: `npm run lint --workspace=@carvd/website && npm run typecheck --workspace=@carvd/website && npm test --workspace=@carvd/website -- --run && npm run build --workspace=@carvd/website`

Expected: all commands exit `0`.

- [ ] **Step 5: Commit**

Commit: `fix: route protected preview authentication`
