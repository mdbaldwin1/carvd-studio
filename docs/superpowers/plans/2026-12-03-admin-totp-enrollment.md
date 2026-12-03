# Administrator TOTP Enrollment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a tested administrator Security page that enrolls and verifies Better Auth TOTP without persisting enrollment secrets.

**Architecture:** A lazy-loaded route inside the existing protected admin layout calls the existing Better Auth React client. Component-local state holds the TOTP URI and backup codes only until verification succeeds or the page unmounts.

**Tech Stack:** React 19, React Router, Better Auth client, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-03-admin-totp-enrollment-design.md`

## Global Constraints

- No password, TOTP URI, backup code, or verification code may enter a URL, log, analytics event, or persistent browser storage.
- Keep the route behind the existing `ProtectedRoute role="admin"` boundary.
- Use the existing Better Auth client; do not add an API wrapper or schema migration.

## Review Focus

- A rejected password must not reveal enrollment material and must allow retry.
- A rejected TOTP code must retain the current enrollment so the administrator can retry.
- Repeated submission while a request is pending must be disabled.
- Successful verification must clear enrollment secrets from React state.
- Navigation must expose Security only to the protected admin workspace.

---

### Task 1: Administrator security enrollment page

**Files:**

- Create: `packages/website/src/pages/admin/SecurityPage.tsx`
- Create: `packages/website/src/pages/admin/SecurityPage.test.tsx`
- Modify: `packages/website/src/auth/WorkspaceRoutes.tsx`
- Modify: `packages/website/src/auth/WorkspaceLayout.tsx`
- Modify: `CHANGELOG.md`

**Interfaces:**

- Consumes: `authClient.twoFactor.enable({ password })` and `authClient.twoFactor.verifyTotp({ code })`.
- Produces: protected `/admin/security` route and Security navigation item.

- [ ] **Step 1: Write failing page and routing tests**

Test password enablement, enrollment display, verification cleanup, retryable errors, pending-state prevention, and protected navigation.

- [ ] **Step 2: Run focused tests and verify they fail because the page and route are absent**

Run: `npm test --workspace=@carvd/website -- --run src/pages/admin/SecurityPage.test.tsx src/auth/ProtectedRoute.test.tsx`

- [ ] **Step 3: Implement the minimal page, route, navigation, and changelog entry**

Keep all sensitive enrollment values in component state and clear them after successful verification.

- [ ] **Step 4: Run focused tests and verify they pass**

Run: `npm test --workspace=@carvd/website -- --run src/pages/admin/SecurityPage.test.tsx src/auth/ProtectedRoute.test.tsx`

- [ ] **Step 5: Run website quality gates**

Run lint, typecheck, the full website test suite, and the production build.

- [ ] **Step 6: Commit**

Commit with `fix: add administrator authenticator enrollment`.
