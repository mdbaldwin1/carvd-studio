# Admin, Commerce, and Affiliates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add recoverable encrypted licensing data, Better Auth, an administrator and affiliate experience in the existing website, Stripe purchase fulfillment, and a first-party low-volume affiliate ledger.

**Architecture:** The Nest API remains the only trusted boundary and owns authentication, encryption, commerce, licensing, affiliate accounting, and audit writes. The existing Vite/React website adds lazy `/sign-in`, `/admin`, and `/affiliate` surfaces and keeps analytics outside protected routes. Stripe and email are adapter-backed and synthetic in tests; production provisioning remains an operator step.

**Tech Stack:** NestJS 12, Drizzle/PostgreSQL, Better Auth, Stripe Node SDK, Node crypto AES-256-GCM, React 19, React Router 7, Tailwind 4, Vitest, Supertest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-30-admin-commerce-affiliates-design.md`

## Global Constraints

- Use the existing `packages/api` and `packages/website`; do not add a frontend package.
- Use test-driven development for every behavior change.
- All schema changes are additive and committed as Drizzle SQL migrations.
- Validation continues to use license HMACs; plaintext recovery is admin-only.
- Never log, place in URLs, or send to analytics plaintext keys, email, ciphertext material, payment secrets, webhook bodies, or auth credentials.
- No live external mutations, production provisioning, or secret creation.
- Update `CHANGELOG.md` and the cutover runbook for user/operator-visible changes.

## Review Focus

- A database copy without encryption configuration must not reveal keys or emails, while missing old keys must not invalidate ordinary licenses.
- Cross-origin/cookie mistakes must not allow an untrusted website to create sessions or invoke an administrator mutation.
- Duplicate/out-of-order Stripe events and partial refunds must not duplicate licenses or over-reverse affiliate commissions.
- Protected routes and key-reveal DOM must never initialize PostHog or public-site analytics.
- Concurrent payout, refund, reveal, and device actions must preserve ledger/audit invariants and idempotency.

---

### Task 1: Encryption, recovery schema, and migration gate

**Files:**

- Create: `packages/api/src/security/field-encryption.service.ts`
- Create: `packages/api/src/security/field-encryption.service.spec.ts`
- Create: `packages/api/src/database/recovery.repository.ts`
- Create: `packages/api/src/database/recovery.repository.integration-spec.ts`
- Modify: `packages/api/src/config/configuration.ts`
- Modify: `packages/api/src/config/configuration.spec.ts`
- Modify: `packages/api/src/database/schema.ts`
- Create: `packages/api/drizzle/0004_recoverable_license_data.sql`
- Modify: `packages/api/src/commerce/legacy-import.service.ts`
- Modify: `packages/api/src/commerce/legacy-import.service.spec.ts`
- Modify: `packages/api/src/database/commerce.repository.ts`
- Modify: `packages/api/src/database/commerce.repository.integration-spec.ts`

**Interfaces:**

- Produces: `FieldEncryptionService.encrypt(context, plaintext): EncryptedField`, `decrypt(context, encrypted): string`; transactional recovery persistence; missing/mismatch counts in import reports.

- [ ] Write failing unit tests for AES-GCM round trip, random nonce, context mismatch, tampering, version rotation, malformed key ring, and missing active version.
- [ ] Run the focused tests and confirm failure because encryption/config interfaces do not exist.
- [ ] Implement the versioned encryption configuration and `FieldEncryptionService` with authenticated entity/field context.
- [ ] Run focused tests and confirm green.
- [ ] Write failing PostgreSQL tests proving encrypted email/key storage commits with HMAC state, replay verifies HMAC equality, dry-run writes nothing, and missing/mismatched recovery records are reported.
- [ ] Add additive `customer_secrets` and `license_secrets` tables plus repository methods; update import/apply transaction to persist encrypted values.
- [ ] Run API unit/integration suites and migration-from-empty verification.
- [ ] Commit `feat: encrypt recoverable license data`.

### Task 2: License issuance and transactional audit primitives

**Files:**

- Create: `packages/api/src/licensing/license-key-generator.ts`
- Create: `packages/api/src/licensing/license-key-generator.spec.ts`
- Create: `packages/api/src/admin/audit.service.ts`
- Create: `packages/api/src/admin/audit.service.spec.ts`
- Create: `packages/api/src/database/admin.repository.ts`
- Create: `packages/api/src/database/admin.repository.integration-spec.ts`
- Modify: `packages/api/src/database/schema.ts`
- Create: `packages/api/drizzle/0005_admin_audit_and_issuance.sql`

**Interfaces:**

- Consumes: `FieldEncryptionService` and recovery repository from Task 1.
- Produces: `LicenseKeyGenerator.generate(): string`, `AdminRepository.issueLicense(...)`, `replaceLicense(...)`, `withAudit(...)`.

- [ ] Write failing tests for the versioned case-insensitive key format, checksum, entropy source, collision retry, and no key leakage in errors.
- [ ] Implement the key generator and run focused tests green.
- [ ] Write failing integration tests for complimentary issuance, replacement relationship, HMAC/encrypted storage, append-only allowlisted audit rows, mutation/audit rollback, and idempotency keys.
- [ ] Add issuance/replacement/audit/idempotency schema and repository transactions.
- [ ] Run API unit/integration suites and commit `feat: add audited license administration primitives`.

### Task 3: Better Auth and role authorization

**Files:**

- Modify: `packages/api/package.json`
- Modify: `packages/api/src/main.ts`
- Create: `packages/api/src/auth/auth.ts`
- Create: `packages/api/src/auth/auth.module.ts`
- Create: `packages/api/src/auth/auth.guard.ts`
- Create: `packages/api/src/auth/auth.guard.spec.ts`
- Create: `packages/api/src/auth/roles.decorator.ts`
- Create: `packages/api/src/auth/recent-auth.guard.ts`
- Create: `packages/api/src/auth/recent-auth.guard.spec.ts`
- Create: `packages/api/src/auth/bootstrap-admin.ts`
- Create: `packages/api/src/auth/bootstrap-admin.spec.ts`
- Modify: `packages/api/src/database/schema.ts`
- Create: `packages/api/drizzle/0006_better_auth_and_roles.sql`
- Modify: `packages/api/src/config/configuration.ts`

**Interfaces:**

- Produces: Express 5 Better Auth handler at `/v1/auth/*splat`, `RequireRole`, `AuthGuard`, `RecentAdminAuthGuard`, and `bootstrap-admin` script.

- [ ] Add Better Auth and its Drizzle adapter; generate/review additive auth tables rather than applying an unreviewed CLI migration.
- [ ] Write failing API tests for anonymous, customer, affiliate, admin, suspended affiliate, unverified email, missing TOTP, auth older than 10 minutes, trusted/untrusted origins, host-only preview cookies, and production cookie attributes.
- [ ] Mount Better Auth before body parsing, with explicit allowed hosts/origins and database-backed rate limits; implement server-side session/role/recent-auth guards.
- [ ] Write failing bootstrap tests for zero, one, multiple, unverified, repeat, and wrong-HMAC cases; implement the dedicated-secret one-time promotion command.
- [ ] Run auth/API suites, typecheck, build, and commit `feat: add Better Auth administration roles`.

### Task 4: Administrator and affiliate API contracts

**Files:**

- Create: `packages/api/src/admin/admin.module.ts`
- Create: `packages/api/src/admin/admin.controller.ts`
- Create: `packages/api/src/admin/admin.service.ts`
- Create: `packages/api/src/admin/admin.e2e-spec.ts`
- Create: `packages/api/src/admin/dto/*.ts`
- Create: `packages/api/src/affiliates/affiliates.module.ts`
- Create: `packages/api/src/affiliates/affiliates.controller.ts`
- Create: `packages/api/src/affiliates/affiliates.service.ts`
- Create: `packages/api/src/affiliates/affiliates.e2e-spec.ts`
- Modify: `packages/api/src/app.module.ts`

**Interfaces:**

- Consumes: auth guards and audited repository commands.
- Produces: paginated admin summaries/search/detail/actions and authenticated affiliate self-service endpoints with stable redacted DTOs.

- [ ] Write failing e2e tests for authorization on every endpoint, pagination bounds, exact-email/provider-order/license-suffix searches, redaction, no-store/referrer headers, recent-auth actions, confirmation/idempotency, and affiliate isolation.
- [ ] Implement minimal controllers/services/DTOs using repository projections that never return device hashes, ciphertext, HMACs, or unrelated customer data.
- [ ] Add key reveal with audit-before-decrypt and in-memory-only response contract; add device deactivation, limit, revoke, issue, replace, and affiliate invitation actions.
- [ ] Run API suites and commit `feat: expose protected support administration api`.

### Task 5: Protected website shell and analytics boundary

**Files:**

- Modify: `packages/website/package.json`
- Modify: `packages/website/src/App.tsx`
- Modify: `packages/website/src/analytics/PostHogPageviews.tsx`
- Modify: `packages/website/src/analytics/PostHogPageviews.test.tsx`
- Create: `packages/website/src/auth/auth-client.ts`
- Create: `packages/website/src/auth/ProtectedRoute.tsx`
- Create: `packages/website/src/auth/ProtectedRoute.test.tsx`
- Create: `packages/website/src/pages/auth/SignInPage.tsx`
- Create: `packages/website/src/pages/admin/AdminLayout.tsx`
- Create: `packages/website/src/pages/admin/AdminDashboardPage.tsx`
- Create: `packages/website/src/pages/affiliate/AffiliateLayout.tsx`
- Create: `packages/website/src/pages/affiliate/AffiliateDashboardPage.tsx`
- Modify: `packages/website/src/tailwind.css`

**Interfaces:**

- Consumes: Better Auth `/v1/auth` and role-bearing session.
- Produces: lazy protected routes and shared authenticated API client.

- [ ] Write failing routing tests proving public analytics mounts on public pages and never initializes on `/sign-in`, `/admin/*`, or `/affiliate/*`, including direct navigation and client transitions.
- [ ] Add Better Auth React client and protected role-aware route shell; keep API authorization authoritative.
- [ ] Build accessible responsive admin/affiliate navigation using existing website primitives and semantic tests.
- [ ] Verify website lint, typecheck, tests, build, accessibility smoke, and commit `feat: add protected website administration shell`.

### Task 6: Customer, license, device, and audit console

**Files:**

- Create: `packages/website/src/pages/admin/CustomersPage.tsx`
- Create: `packages/website/src/pages/admin/CustomerDetailPage.tsx`
- Create: `packages/website/src/pages/admin/LicensesPage.tsx`
- Create: `packages/website/src/pages/admin/AuditPage.tsx`
- Create tests beside each page
- Create: `packages/website/src/components/admin/KeyRevealDialog.tsx`
- Create: `packages/website/src/components/admin/ConfirmAdminAction.tsx`
- Create: `packages/website/src/api/admin.ts`

**Interfaces:**

- Consumes: Task 4 admin DTOs.
- Produces: complete internal support workflows in the existing website.

- [ ] Write failing component/integration tests for search/detail, masked-by-default keys, reveal timeout/navigation clearing, resend, replacement offline-certificate warning, device deactivation, limit/revoke/complimentary actions, confirmation, idempotency, errors, loading, keyboard use, and audit display.
- [ ] Implement the API client and pages without browser persistence of sensitive responses.
- [ ] Run website checks and API authorization regressions; commit `feat: add customer license and device console`.

### Task 7: Stripe Checkout and webhook fulfillment

**Files:**

- Modify: `packages/api/package.json`
- Create: `packages/api/src/commerce/stripe/stripe.client.ts`
- Create: `packages/api/src/commerce/stripe/stripe.service.ts`
- Create: `packages/api/src/commerce/stripe/stripe-webhook.controller.ts`
- Create: `packages/api/src/commerce/stripe/stripe.e2e-spec.ts`
- Create: `packages/api/src/database/stripe.repository.integration-spec.ts`
- Modify: `packages/api/src/database/schema.ts`
- Create: `packages/api/drizzle/0007_stripe_commerce.sql`
- Modify: `packages/api/src/main.ts`
- Modify: `packages/api/src/config/configuration.ts`

**Interfaces:**

- Consumes: issuance/audit primitives.
- Produces: `POST /v1/checkout/sessions`, exact raw `POST /v1/webhooks/stripe`, idempotent purchase fulfillment and refund/dispute transitions.

- [ ] Write failing tests for one mapped perpetual item, server-owned price/amount, opaque referral input, Checkout idempotency, raw signature verification, event dedupe, async success/failure, out-of-order refund, partial/full refund, dispute suspend/restore, and coexistence with Lemon Squeezy.
- [ ] Add Stripe SDK behind an injectable adapter, purchase intents, provider mappings, event normalization, and transactional fulfillment.
- [ ] Extend exact raw-body routing without changing Better Auth or Lemon Squeezy parsing/limits.
- [ ] Run API unit/integration/e2e suites and commit `feat: fulfill Stripe license purchases`.

### Task 8: Delivery outbox and website checkout migration

**Files:**

- Create: `packages/api/src/delivery/delivery.module.ts`
- Create: `packages/api/src/delivery/delivery.service.ts`
- Create: `packages/api/src/delivery/delivery.controller.ts`
- Create: `packages/api/src/delivery/delivery.service.spec.ts`
- Modify: `packages/api/src/database/schema.ts`
- Create: `packages/api/drizzle/0008_delivery_outbox.sql`
- Modify: `packages/website/src/components/BuyButton.tsx`
- Modify: `packages/website/src/components/BuyButton.test.tsx`
- Create: `packages/website/src/pages/CheckoutSuccessPage.tsx`
- Create: `packages/website/src/pages/CheckoutCancelPage.tsx`
- Create: `packages/website/src/api/checkout.ts`

**Interfaces:**

- Consumes: fulfilled purchases and encrypted license secrets.
- Produces: retryable email outbox/cron endpoint and Stripe-hosted Checkout navigation.

- [ ] Write failing tests for atomic outbox enqueue, bounded claim, leases, retry/backoff, permanent failure, resend, no secret in stored body/logs, and webhook acknowledgment independent of delivery.
- [ ] Implement adapter-backed email composition at send time and protected cron processing.
- [ ] Write failing website tests for Stripe session creation, same-window hosted navigation, failure fallback, success polling that never fulfills, referral continuity, and Lemon Squeezy cutover flag.
- [ ] Implement website purchase flow and run API/website checks; commit `feat: deliver Stripe license purchases`.

### Task 9: Affiliate attribution and immutable commission ledger

**Files:**

- Modify: `packages/api/src/database/schema.ts`
- Create: `packages/api/drizzle/0009_affiliate_program.sql`
- Create: `packages/api/src/affiliates/referral-token.service.ts`
- Create: `packages/api/src/affiliates/referral-token.service.spec.ts`
- Create: `packages/api/src/affiliates/commission.service.ts`
- Create: `packages/api/src/affiliates/commission.service.spec.ts`
- Create: `packages/api/src/database/affiliate.repository.ts`
- Create: `packages/api/src/database/affiliate.repository.integration-spec.ts`
- Extend Task 4 affiliate controller/service tests.

**Interfaces:**

- Produces: invitation/agreement/code/token/attribution records, immutable minor-unit commission entries, maturity/approval/correction, and atomic payout allocation.

- [ ] Write failing unit tests for opaque token HMAC/expiry/revocation, last eligible click, coupon uniqueness, 30% floor rounding across currency exponents, cumulative refunds capped at earned, self-referral flagging, and no cross-currency grouping.
- [ ] Write failing integration tests for invitation claim, terms snapshot, suspended affiliate behavior, duplicate Stripe events, concurrent refund/payout, immutable entries, manual correction reason, payout idempotency, and complimentary-license independence.
- [ ] Implement additive schema/services/repository and connect eligible Stripe fulfillment to commission creation.
- [ ] Run API suites and commit `feat: add first-party affiliate accounting`.

### Task 10: Affiliate and commission website experiences

**Files:**

- Create: `packages/website/src/pages/affiliate/AffiliateProgramPage.tsx`
- Create: `packages/website/src/pages/affiliate/AffiliateSalesPage.tsx`
- Create: `packages/website/src/pages/affiliate/AffiliatePayoutsPage.tsx`
- Create: `packages/website/src/pages/admin/AffiliatesPage.tsx`
- Create: `packages/website/src/pages/admin/AffiliateDetailPage.tsx`
- Create: `packages/website/src/pages/admin/CommissionsPage.tsx`
- Create: `packages/website/src/api/affiliates.ts`
- Create tests beside each page
- Create: `packages/website/src/referrals/ReferralCapture.tsx`
- Create: `packages/website/src/referrals/ReferralCapture.test.tsx`

**Interfaces:**

- Consumes: Task 9 protected APIs.
- Produces: invitation acceptance, referral capture, affiliate privacy-safe portal, and admin approval/payout workflows.

- [ ] Write failing tests for invitation acceptance/terms, code capture, opaque cookie behavior, portal redaction, rate/window edits, suspension, free license, approval, correction, payout grouping, and protected analytics boundary.
- [ ] Implement the pages and referral capture without client-side commission authority.
- [ ] Run website checks and cross-surface e2e tests; commit `feat: add affiliate and commission portals`.

### Task 11: Operational reporting and documentation

**Files:**

- Extend admin/API summary files from Tasks 4-6
- Modify: `packages/api/README.md`
- Modify: `packages/website/src/pages/PrivacyPolicyPage.tsx`
- Modify: `packages/website/src/pages/TermsPage.tsx`
- Modify: `docs/runbooks/license-api-cutover.md`
- Create: `docs/runbooks/stripe-commerce-cutover.md`
- Modify: `CHANGELOG.md`
- Modify: `.github/workflows/test.yml`

**Interfaces:**

- Produces: bounded operational reports and complete provisioning/cutover/recovery instructions.

- [ ] Add failing tests for aggregate reports that never expose PII/secrets and remain bounded at empty/large datasets.
- [ ] Add dashboard reporting for recovery completeness, delivery failures, Stripe events, activations, affiliates, commissions, and payouts.
- [ ] Document Better Auth, encryption rotation, Stripe Managed Payments, webhook, email cron, admin bootstrap, affiliate agreement/payout, backup/restore, cutover, rollback, and PostHog exclusions.
- [ ] Extend CI for API/website/auth/Stripe integration and production analytics-boundary checks.
- [ ] Run all scoped checks and commit `docs: add commerce administration operations`.

### Task 12: Full qualification and independent review

**Files:**

- Modify only files required by discovered failures/review findings.

- [ ] Apply every migration to a fresh disposable PostgreSQL database and a copy of the pre-Task-1 schema; verify additive upgrade and recovery completeness behavior.
- [ ] Run API lint, typecheck, build, full tests, database integration, and e2e suites.
- [ ] Run website lint, typecheck, test, build, and Playwright flows for public, sign-in, admin, affiliate, referral, and checkout paths.
- [ ] Run desktop lint, typecheck, unit, build, and licensing end-to-end regression suites.
- [ ] Verify production bundles contain no test keys, provider secrets, encryption keys, plaintext fixtures, or analytics on protected routes.
- [ ] Conduct independent security review, whole-branch code review, and resolve all findings with focused regressions.
- [ ] Record exact remaining operator actions; do not claim production activation, checkout, delivery, or payouts occurred.
- [ ] Commit final fixes with conventional prefixes and hand off the clean reviewed branch.
