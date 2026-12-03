# License and Entitlements API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build, deploy, and immediately cut Carvd Studio production licensing over to a NestJS entitlement API running as one zero-config Vercel Function while preserving every existing Lemon Squeezy key and offline perpetual access.

**Architecture:** Add an independently deployed `packages/api` NestJS modular monolith using the default Express adapter, packaged by Vercel's zero-configuration framework detection as one scale-to-zero Function, and backed by Drizzle plus Neon Postgres. Explicit health, licensing, entitlements, commerce, database, and security modules import and temporarily synchronize Lemon Squeezy licenses, atomically manage device activations, and issue Ed25519-signed device certificates that the Electron main process validates locally. The desktop migrates existing cached licenses on first post-upgrade use and never requires periodic online validation after receiving a Carvd certificate.

**Tech Stack:** TypeScript, NestJS with the default Express adapter, one zero-config Vercel Node.js Function, Neon Postgres, Drizzle ORM/Drizzle Kit, Node `crypto` Ed25519 and HMAC-SHA-256, Vitest, Supertest, Electron Store.

**Spec:** `docs/superpowers/specs/2026-11-16-license-entitlements-api-design.md`

## Global Constraints

- Feature work starts from `develop`, uses conventional commits, and reaches production through the repository's PR workflow.
- Add a `[Unreleased]` changelog entry for the customer-visible licensing migration.
- Existing Lemon Squeezy license key bytes remain case-sensitive; only surrounding ASCII whitespace is trimmed.
- Never persist or log a plaintext license key, signing private key, HMAC pepper, customer email, or installation UUID.
- The NestJS API uses the default Express adapter and default Vercel Node.js Functions runtime, deploys as one zero-config Function independently from `packages/website`, and is exposed at `api.carvd-studio.com`.
- `AppModule` composes health, licensing, entitlements, commerce, database, and security modules; do not create per-route Vercel Function entrypoints.
- Bootstrap owns the global `/v1` prefix, strict DTO validation, stable error envelope, request ids, `Cache-Control: no-store`, conservative body limits, and raw-body capture for signed webhooks.
- The production cutover follows successful import reconciliation and smoke testing immediately; no prolonged dual-runtime period is planned.
- The existing Lemon Squeezy checkout remains live temporarily, so `license_key_created`, `license_key_updated`, and `order_refunded` webhooks must synchronize post-import changes before desktop cutover.
- Stripe checkout, Stripe webhook handling, cloud sync, user accounts, mobile, and web-app behavior are out of scope.
- Desktop, API, and website scoped lint, typecheck, and test gates remain green.

## Review Focus

- Two simultaneous activation requests for the final available slot: exactly one succeeds and the other returns `activation_limit_reached`.
- A migrated desktop starts while the Carvd API is unavailable: existing paid access remains available with `migration_pending`, but no new key can be activated.
- The same Lemon Squeezy webhook or import is replayed: no duplicate customer, purchase, entitlement, license, or activation is created.
- A certificate is altered, signed by an unknown key, or presented on another installation: local validation rejects it without erasing a still-valid legacy migration cache.
- An imported key differs only by case from another key: both remain distinct; a true trim-normalization collision aborts and is reported without partially applying the import.

---

## File Structure

### New API workspace

- `packages/api/package.json` — workspace scripts and runtime dependencies.
- `packages/api/tsconfig.json` — strict Node TypeScript configuration.
- `packages/api/vitest.config.ts` — unit/integration test configuration.
- `packages/api/src/main.ts` — zero-config Vercel/Nest bootstrap using the default Express adapter and raw-body capture.
- `packages/api/src/app.module.ts` — modular-monolith composition root.
- `packages/api/drizzle.config.ts` — migration configuration.
- `packages/api/src/config/configuration.ts` — validated, lazily read server configuration.
- `packages/api/src/common/filters/api-exception.filter.ts` — stable redacted error envelope.
- `packages/api/src/common/middleware/request-id.middleware.ts` — bounded incoming/generated request ids.
- `packages/api/src/common/interceptors/api-response.interceptor.ts` — request-id propagation and no-store responses.
- `packages/api/src/health/health.module.ts` and `health.controller.ts` — non-secret readiness route.
- `packages/api/src/licensing/` — DTO/contracts, controller, service, and licensing repositories.
- `packages/api/src/entitlements/` — entitlement decisions and source-to-grant translation.
- `packages/api/src/commerce/` — legacy import and the temporary signed Lemon Squeezy bridge.
- `packages/api/src/database/` — global Drizzle/Neon module, schema, and transactional repository providers.
- `packages/api/src/security/` — license/device HMACs, Ed25519 certificates, redaction, and signing configuration.
- `packages/api/scripts/export-lemonsqueezy.ts` — paginated Lemon Squeezy API extraction to stdout.
- `packages/api/scripts/import-legacy-licenses.ts` — streamed manifest dry-run/apply command.
- `packages/api/scripts/generate-signing-key.ts` — Ed25519 provisioning helper.
- `packages/api/drizzle/*.sql` — committed database migrations.

### Desktop migration

- `packages/desktop/src/main/license-api.ts` — Carvd API transport.
- `packages/desktop/src/main/license-certificate.ts` — local signature and subject verification.
- `packages/desktop/src/main/installation-id.ts` — persistent random installation UUID.
- `packages/desktop/src/main/license.ts` — provider-neutral state machine and migration behavior.
- `packages/desktop/src/main/license-public-keys.ts` — tracked public verification keys by `kid`.
- Existing desktop tests and E2E license-flow tests — migrated and expanded.

### Documentation and operations

- `packages/api/README.md` — local development, environment, migration, and deployment.
- `docs/runbooks/license-api-cutover.md` — exact production import, smoke test, immediate cutover, monitoring, and rollback checklist.
- `CHANGELOG.md` — `[Unreleased]` migration entry.

---

### Task 1: Scaffold the NestJS Modular Monolith and Security Contracts

**Files:**

- Create: `packages/api/package.json`
- Create: `packages/api/tsconfig.json`
- Create: `packages/api/vitest.config.ts`
- Create: `packages/api/src/main.ts`
- Create: `packages/api/src/app.module.ts`
- Create: `packages/api/src/config/configuration.ts`
- Create: `packages/api/src/health/health.module.ts`
- Create: `packages/api/src/health/health.controller.ts`
- Create: `packages/api/src/licensing/licensing.module.ts`
- Create: `packages/api/src/entitlements/entitlements.module.ts`
- Create: `packages/api/src/commerce/commerce.module.ts`
- Create: `packages/api/src/database/database.module.ts`
- Create: `packages/api/src/security/security.module.ts`
- Create: `packages/api/src/security/license-key.service.ts`
- Create: `packages/api/src/security/certificate.service.ts`
- Create: `packages/api/src/licensing/contracts/license.contracts.ts`
- Test: `packages/api/src/config/configuration.spec.ts`
- Test: `packages/api/src/security/license-key.service.spec.ts`
- Test: `packages/api/src/security/certificate.service.spec.ts`
- Test: `packages/api/test/app-bootstrap.e2e-spec.ts`
- Modify: `package-lock.json`

**Interfaces:**

- Produces: `normalizeLicenseKey(key: string): string`
- Produces: `licenseKeyHmac(key: string, pepper: string): string`
- Produces: injectable `LicenseKeyService` and `CertificateService` providers with `signCertificate(payload: LicenseCertificatePayload): string` and test-only verification helpers.
- Produces: stable `LicenseApiErrorCode`, activation request/response, validation response, deactivation response, and versioned certificate types.
- Produces: `createApp(): Promise<INestApplication>` with the global `v1` prefix, default Express adapter, and raw-body capture enabled.

- [ ] **Step 1: Provision the development Vercel project and Neon test database**

Use Vercel Marketplace discovery, install the selected Neon integration, link it to the independent `packages/api` project, and pull only environment variable names/configuration into the worktree. Do not display or commit secret values. Production data is not imported in this task.

- [ ] **Step 2: Add the minimal workspace/test scaffolding**

Create `package.json`, strict TypeScript/Vitest/Nest configuration, module directories, and workspace scripts for lint, typecheck, unit tests, Nest/Supertest application tests, database integration tests, migrations, and legacy import/export. Add `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `reflect-metadata`, `rxjs`, `supertest`, `@neondatabase/serverless`, `drizzle-orm`, `drizzle-kit`, and `vitest`. Rely on Vercel's zero-configuration NestJS detection; do not add per-route Function files or custom build/routing configuration. Run `npm install` so the workspace is addressable before the first red test.

- [ ] **Step 3: Write failing configuration and key-normalization tests**

Assert that required server variables fail with named configuration errors, lazy configuration does not throw at module import, trimming removes only surrounding ASCII whitespace, case is preserved, HMAC output is deterministic, and full keys never appear in thrown errors.

- [ ] **Step 4: Run the focused tests and verify failure**

Run: `npm test --workspace=@carvd/api -- --run src/config/configuration.spec.ts src/security/license-key.service.spec.ts`

Expected: FAIL because the API workspace and providers do not exist.

- [ ] **Step 5: Implement minimal configuration and key helpers**

Use strict TypeScript and Nest dependency injection. `AppModule` imports `HealthModule`, `LicensingModule`, `EntitlementsModule`, `CommerceModule`, `DatabaseModule`, and `SecurityModule`; modules that are completed in later tasks may start as empty shells with explicit exports. Configuration exposes lazy getters for `DATABASE_URL`, separate license/device HMAC peppers, active signing key id/private key, and Lemon Squeezy webhook secret.

- [ ] **Step 6: Write failing certificate tests**

Cover Ed25519 round-trip, payload version, `kid`, altered payload, altered signature, unknown `kid`, wrong device subject, and malformed compact encoding. Assert failures expose only stable error codes.

- [ ] **Step 7: Implement injectable compact signed certificates with Node `crypto`**

Use `base64url(header).base64url(payload).base64url(signature)` with an explicit `alg: EdDSA`, `typ: carvd-license`, certificate version `1`, and no private key material outside the signing call.

- [ ] **Step 8: Write the failing Nest bootstrap smoke test**

Use `createApp()` with Supertest and assert that `/v1/health` responds, `/health` is `404`, all six modules compile in one application, and raw-body capture is enabled for the later commerce controller without logging body bytes. Task 4 adds and tests request ids, `Cache-Control: no-store`, validation, errors, and body limits globally.

- [ ] **Step 9: Implement the minimal Nest bootstrap and module shells**

Bootstrap the default Express adapter with `{ rawBody: true }`, set the `v1` global prefix, and compose the six named modules. Add only the minimal health controller needed for the smoke test; Task 4 owns the complete global HTTP protections.

- [ ] **Step 10: Run API lint, typecheck, and focused tests**

Run: `npm run lint --workspace=@carvd/api && npm run typecheck --workspace=@carvd/api && npm test --workspace=@carvd/api -- --run`

Expected: all checks PASS.

- [ ] **Step 11: Commit**

```bash
git add packages/api package-lock.json
git commit -m "feat: scaffold license api contracts"
```

### Task 2: Implement the Database and Entitlements Modules

**Files:**

- Create: `packages/api/drizzle.config.ts`
- Modify: `packages/api/src/database/database.module.ts`
- Create: `packages/api/src/database/database.provider.ts`
- Create: `packages/api/src/database/schema.ts`
- Create: `packages/api/src/database/license.repository.ts`
- Create: `packages/api/src/database/commerce.repository.ts`
- Create: `packages/api/src/database/license.repository.integration-spec.ts`
- Create: `packages/api/src/database/commerce.repository.integration-spec.ts`
- Modify: `packages/api/src/entitlements/entitlements.module.ts`
- Create: `packages/api/src/entitlements/entitlements.service.ts`
- Test: `packages/api/src/entitlements/entitlements.service.spec.ts`
- Create: `packages/api/drizzle/0000_license_entitlements.sql`

**Interfaces:**

- Consumes: normalized/HMAC keys and contract types from Task 1.
- Produces: global `DatabaseModule` and injected `DRIZZLE_DATABASE` provider backed by Neon.
- Produces: `EntitlementsService.hasActiveEntitlement(customerId: string, code: "desktop_v1", at: Date): Promise<boolean>`.
- Produces: `findLicenseForValidation(keyHmac: string): Promise<LicenseRecord | null>`
- Produces: `activateInstallation(input: ActivationMutation): Promise<ActivationMutationResult>`
- Produces: `deactivateInstallation(input: DeactivationMutation): Promise<boolean>`
- Produces: `applyLegacyManifest(manifest: LegacyLicenseManifest, mode: "dry-run" | "apply"): Promise<ImportReport>`
- Produces: `applyProviderEvent(event: ProviderLicenseEvent): Promise<ProviderEventResult>`

- [ ] **Step 1: Write failing schema, repository, and entitlement-provider tests**

Against `TEST_DATABASE_URL`, cover all tables/constraints from the design, Nest provider injection, idempotent purchase/license upsert, case-distinct key HMACs, trim collision rollback, disabled/revoked lookup, active-device idempotency, deactivation, entitlement date/status decisions, and the one-time migration replacement flag.

- [ ] **Step 2: Add the global DatabaseModule, Drizzle schema, migration, and lazy Neon provider**

Map `customers`, `products`, `plans`, `purchases`, `entitlements`, `licenses`, `activations`, and `provider_events` exactly to the approved design. Store emails and device ids only in their specified normalized/hashed forms. Export repository providers, not the raw database client, to domain modules.

- [ ] **Step 3: Implement the EntitlementsService and commerce repository transactions**

Each manifest applies in one transaction. Dry-run performs all validation and reconciliation without writes. Apply mode uses provider identifiers for idempotency and aborts the whole manifest on conflict.

- [ ] **Step 4: Implement atomic activation enforcement**

Lock the license row with `SELECT ... FOR UPDATE` inside a transaction before counting active activations and inserting. Return an existing activation idempotently. Permit the recorded migration replacement only when there are no Carvd activations and no previous allowance.

- [ ] **Step 5: Run migrations against the disposable test database and execute integration tests**

Run against a fresh loopback cluster using the test WebSocket helper: `npm run db:migrate --workspace=@carvd/api -- --database-env TEST_DATABASE_URL && npm run test:integration --workspace=@carvd/api`. Supply the target credential only through protected environment input; for vanilla PostgreSQL without that proxy, apply committed SQL with `psql` and libpq environment variables as described in the API README.

Expected: repository tests PASS, including the concurrent-final-slot test.

- [ ] **Step 6: Commit**

```bash
git add packages/api/drizzle.config.ts packages/api/drizzle packages/api/src/database packages/api/src/entitlements
git commit -m "feat: add entitlement persistence"
```

### Task 3: Build the Commerce Module's Legacy Import and Reconciliation Pipeline

**Files:**

- Modify: `packages/api/src/commerce/commerce.module.ts`
- Create: `packages/api/src/commerce/legacy-import.service.ts`
- Create: `packages/api/src/commerce/legacy-import.service.spec.ts`
- Create: `packages/api/scripts/export-lemonsqueezy.ts`
- Create: `packages/api/scripts/export-lemonsqueezy.test.ts`
- Create: `packages/api/scripts/import-legacy-licenses.ts`
- Create: `packages/api/scripts/import-legacy-licenses.test.ts`
- Create: `packages/api/test/fixtures/legacy-manifest.v1.json`
- Modify: `.gitignore`
- Modify: `packages/api/package.json`

**Interfaces:**

- Consumes: `applyLegacyManifest` from Task 2.
- Produces: `LegacyLicenseManifestV1` with customers, orders, licenses, and instances.
- Produces: `validateLegacyManifest(value: unknown): LegacyLicenseManifestV1`
- Produces: `exportLemonSqueezyManifest(client: LemonSqueezyAdminClient): Promise<LegacyLicenseManifestV1>`
- Produces: CLI pipeline `npm run legacy:export | npm run legacy:import -- --dry-run|--apply`.

- [ ] **Step 1: Write failing normalized-manifest validation tests**

Cover missing associations, invalid dates, duplicate provider ids, disabled/expired keys, case-distinct keys, trim collisions, instance counts, unknown product/variant mapping, and redacted reconciliation output.

- [ ] **Step 2: Implement manifest validation and deterministic reconciliation reports**

Reports contain counts and provider record ids only; never emit full keys, customer emails, or installation identifiers.

- [ ] **Step 3: Write failing Lemon Squeezy extraction tests using paginated fixtures**

Assert pagination through `/v1/license-keys`, `/v1/license-key-instances`, and required order/customer relations; retry safe transient failures; reject test-mode/live-mode mixing; and write only the normalized manifest to stdout.

- [ ] **Step 4: Implement the API extractor and streamed importer**

Read `LEMON_SQUEEZY_API_KEY` from the process environment. Do not accept it on the command line. Keep real manifests out of tracked directories and add `.private/`/legacy export patterns to `.gitignore`.

- [ ] **Step 5: Run fake-manifest dry-run and apply tests twice**

Run: `npm test --workspace=@carvd/api -- --run src/commerce/legacy-import.service.spec.ts scripts/export-lemonsqueezy.test.ts scripts/import-legacy-licenses.test.ts`

Expected: PASS; second apply reports zero duplicate inserts.

- [ ] **Step 6: Commit**

```bash
git add .gitignore packages/api/src/commerce packages/api/scripts packages/api/test packages/api/package.json
git commit -m "feat: add legacy license migration"
```

### Task 4: Implement Global HTTP Protections and the Licensing/Health Modules

**Files:**

- Create: `packages/api/src/common/filters/api-exception.filter.ts`
- Create: `packages/api/src/common/middleware/request-id.middleware.ts`
- Create: `packages/api/src/common/interceptors/api-response.interceptor.ts`
- Create: `packages/api/src/common/http-protections.e2e-spec.ts`
- Modify: `packages/api/src/main.ts`
- Modify: `packages/api/src/health/health.module.ts`
- Modify: `packages/api/src/health/health.controller.ts`
- Modify: `packages/api/src/licensing/licensing.module.ts`
- Create: `packages/api/src/licensing/licensing.controller.ts`
- Create: `packages/api/src/licensing/licensing.service.ts`
- Create: `packages/api/src/licensing/dto/activate-license.dto.ts`
- Create: `packages/api/src/licensing/dto/validate-license.dto.ts`
- Create: `packages/api/src/licensing/dto/deactivate-license.dto.ts`
- Test: `packages/api/src/licensing/licensing.service.spec.ts`
- Test: `packages/api/src/licensing/licensing.e2e-spec.ts`

**Interfaces:**

- Consumes: contracts/crypto from Task 1 and repositories from Task 2.
- Produces: injectable `LicensingService.activate(request: ActivateLicenseRequest): Promise<ActivateLicenseResponse>`.
- Produces: injectable `LicensingService.validate(request: ValidateLicenseRequest): Promise<ValidateLicenseResponse>`.
- Produces: injectable `LicensingService.deactivate(request: DeactivateLicenseRequest): Promise<DeactivateLicenseResponse>`.
- Produces: controller routes `/v1/health` and `/v1/licenses/{activate,validate,deactivate}` inside the single NestJS Vercel Function.

- [ ] **Step 1: Write failing service tests**

Cover valid activation, repeated-device activation, activation limit, disabled/revoked/expired entitlement, wrong entitlement, migration replacement, certificate contents, validate without customer disclosure, and idempotent deactivation.

- [ ] **Step 2: Implement the license service**

Compute key/device HMACs at the boundary, delegate atomic decisions to the repository, sign only successful activation results, and expose stable error codes without provider/internal details.

- [ ] **Step 3: Write failing Nest application contract and abuse-boundary tests**

With a real Nest application and Supertest, cover the global `/v1` prefix, method rejection, content type, body limit before domain work, malformed JSON, missing and unknown fields, oversized names, unsupported client version, redacted errors, bounded incoming/generated request ids, `Cache-Control: no-store`, and health output that does not probe or expose secrets.

- [ ] **Step 4: Implement global bootstrap protections, controllers, and DTOs**

In `createApp()`, use Nest's default Express adapter, the global `v1` prefix, a `ValidationPipe` configured with transformation, whitelist, and unknown-field rejection, a global exception filter with stable error codes/messages, request-id middleware, and a response interceptor that emits the request id and `Cache-Control: no-store`. Configure conservative JSON/raw body limits before controllers execute; keep raw-body capture enabled for Task 5.

- [ ] **Step 5: Run API unit/integration checks**

Run: `npm run lint --workspace=@carvd/api && npm run typecheck --workspace=@carvd/api && npm test --workspace=@carvd/api -- --run && npm run test:integration --workspace=@carvd/api`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/api/src/main.ts packages/api/src/common packages/api/src/health packages/api/src/licensing
git commit -m "feat: add license activation api"
```

### Task 5: Add the Temporary Lemon Squeezy Synchronization Bridge

**Files:**

- Create: `packages/api/src/commerce/lemonsqueezy-signature.service.ts`
- Create: `packages/api/src/commerce/lemonsqueezy-bridge.service.ts`
- Create: `packages/api/src/commerce/lemonsqueezy-bridge.service.spec.ts`
- Create: `packages/api/src/commerce/lemonsqueezy-webhook.controller.ts`
- Create: `packages/api/src/commerce/lemonsqueezy-webhook.e2e-spec.ts`
- Modify: `packages/api/src/commerce/commerce.module.ts`
- Modify: `packages/website/api/webhooks/lemonsqueezy.ts`
- Modify: `packages/website/api/webhooks/lemonsqueezy.test.ts`

**Interfaces:**

- Consumes: `applyProviderEvent` from Task 2 and key HMAC from Task 1.
- Produces: `LemonSqueezySignatureService.verify(rawBody: Buffer, signature: string): boolean`
- Produces: `LemonSqueezyBridgeService.translate(headers: Record<string, string | string[] | undefined>, payload: unknown): ProviderLicenseEvent | null`
- Produces: controller route `/v1/webhooks/lemonsqueezy` inside the single NestJS Function for `license_key_created`, `license_key_updated`, and `order_refunded`.

- [ ] **Step 1: Write failing raw-signature, controller, and event-translation tests**

Use representative official payload shapes and Supertest against the default Express adapter. Cover missing/invalid signatures, changed raw bytes, missing raw body, body-size rejection before signature/domain work, test-mode rejection in production, duplicate fingerprints, create/update/refund translation, unsupported events, request-id propagation, and redacted logs/errors.

- [ ] **Step 2: Implement the bridge providers and controller**

Read `RawBodyRequest<Request>.rawBody` and verify `X-Signature` against those exact bytes before accepting the parsed payload for translation. Never reserialize JSON for verification or log the raw body. Upsert provider resources transactionally. Return `200` for successfully ignored events and retriable `5xx` only for transient processing failures.

- [ ] **Step 3: Keep the existing website purchase-analytics webhook behavior isolated**

Update its comments/tests to make its `order_created`-only analytics responsibility explicit. Do not combine PostHog delivery with entitlement persistence.

- [ ] **Step 4: Run API and website webhook tests**

Run: `npm test --workspace=@carvd/api -- --run src/commerce/lemonsqueezy-bridge.service.spec.ts src/commerce/lemonsqueezy-webhook.e2e-spec.ts && npm test --workspace=@carvd/website -- --run api/webhooks/lemonsqueezy.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/commerce packages/website/api/webhooks/lemonsqueezy*
git commit -m "feat: sync lemon squeezy licenses"
```

### Task 6: Migrate the Desktop to Signed Carvd Certificates

**Files:**

- Create: `packages/desktop/src/main/license-api.ts`
- Create: `packages/desktop/src/main/license-api.test.ts`
- Create: `packages/desktop/src/main/license-certificate.ts`
- Create: `packages/desktop/src/main/license-certificate.test.ts`
- Create: `packages/desktop/src/main/installation-id.ts`
- Create: `packages/desktop/src/main/installation-id.test.ts`
- Create: `packages/desktop/src/main/license-public-keys.ts`
- Modify: `packages/desktop/src/main/license.ts`
- Modify: `packages/desktop/src/main/license.test.ts`
- Delete: `packages/desktop/src/main/lemonsqueezy-api.ts`
- Delete: `packages/desktop/src/main/lemonsqueezy-api.test.ts`
- Modify: `packages/desktop/src/renderer/src/components/licensing/LicenseActivationModal.tsx`
- Modify: `packages/desktop/src/renderer/src/components/licensing/LicenseActivationModal.test.tsx`
- Modify: `packages/desktop/README.md`
- Modify: `packages/desktop/.env.example`

**Interfaces:**

- Consumes: Task 1 API contracts. Tests inject a fixture key; the production public key is added to the trust set during Task 8 before the release build.
- Produces: `getInstallationId(): string`
- Produces: `validateStoredCertificate(certificate: string, installationId: string): LicenseData`
- Produces: provider-neutral `activateRemoteLicense`, `validateRemoteLicense`, and `deactivateRemoteLicense`.
- Preserves: existing renderer/preload `verifyLicense`, `activateLicense`, `deactivateLicense`, and stored `LicenseData` behavior.

- [ ] **Step 1: Write failing installation-id and certificate tests**

Assert a random UUID persists across restarts, no path/hardware fingerprint is used, correct certificates map to `LicenseData`, and malformed/altered/unknown-key/wrong-installation certificates fail safely.

- [ ] **Step 2: Implement installation identity and local certificate verification**

Use Electron Store for the random UUID and certificate. Use Node `crypto.verify` with the tracked public-key map. Never log certificate content or the installation UUID.

- [ ] **Step 3: Write failing provider-neutral transport tests**

Cover production/default and test base URLs, timeouts, response schema rejection, stable error mapping, no key in logs/errors, and exact activate/validate/deactivate payloads.

- [ ] **Step 4: Implement the Carvd license client and remove the Lemon Squeezy runtime client**

Use `MAIN_VITE_LICENSE_API_URL` for non-production overrides and `https://api.carvd-studio.com/v1` as the production default.

- [ ] **Step 5: Rewrite license state-machine tests before implementation**

Cover local-certificate-first startup, first migration using stored key/legacy instance, successful certificate persistence, `migration_pending` on unreachable API with pre-existing paid cache, no migration fallback for new keys, API invalid-key result, certificate survival across outages, deactivation, and dev-test licensing.

- [ ] **Step 6: Implement the migration state machine**

Preserve existing store keys long enough to migrate. After a valid Carvd certificate is stored, remove dependency on validation timestamps and Lemon Squeezy instance state. Never demote a paid legacy cache solely because migration transport is unavailable.

- [ ] **Step 7: Update licensing copy and documentation**

Replace Lemon Squeezy-specific customer text with provider-neutral receipt/license language. Document the new API override and offline certificate behavior.

- [ ] **Step 8: Run desktop unit gates**

Run: `npm run lint --workspace=@carvd/desktop && npm run typecheck --workspace=@carvd/desktop && npm run test:unit --workspace=@carvd/desktop`

Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add packages/desktop
git commit -m "feat: migrate desktop license validation"
```

### Task 7: Add End-to-End Migration Coverage and Operations Documentation

**Files:**

- Modify: `packages/desktop/tests/e2e/license-trial-lifecycle.spec.ts`
- Modify: `packages/desktop/tests/e2e/data-license-matrix.spec.ts`
- Modify: `packages/desktop/scripts/test-license-flow.cjs`
- Create: `packages/api/README.md`
- Create: `docs/runbooks/license-api-cutover.md`
- Modify: `CHANGELOG.md`

**Interfaces:**

- Consumes: all prior API/desktop interfaces.
- Produces: executable local test flow and operator cutover checklist.

- [ ] **Step 1: Extend the mock license service for Carvd certificates**

Make the test server issue deterministic test-only Ed25519 certificates and expose activate/validate/deactivate behavior matching the API contract.

- [ ] **Step 2: Write failing E2E migration scenarios**

Cover a stored Lemon Squeezy-era paid cache migrating to a certificate, offline relaunch after migration, API-unreachable migration pending, wrong-device certificate rejection, activation limit, and deactivation returning to free mode.

- [ ] **Step 3: Implement only the test harness changes needed for the scenarios**

Do not add production bypasses. Test keys and private signing material remain inside E2E-only controls and are excluded from production builds by the existing inventory boundary.

- [ ] **Step 4: Write the deployment/cutover runbook**

Specify Neon/Vercel provisioning, migrations, signing-key generation, environment variables by name, dry-run import, reconciliation thresholds, webhook configuration, smoke-test keys, immediate release sequence, monitoring queries, rollback triggers, and backup/restore verification. Never include secret values.

- [ ] **Step 5: Update `[Unreleased]` changelog**

Describe preserved existing keys, improved offline resilience, and the provider migration in customer-facing language.

- [ ] **Step 6: Run complete scoped quality gates**

Run: `npm run lint --workspace=@carvd/api && npm run typecheck --workspace=@carvd/api && npm test --workspace=@carvd/api -- --run && npm run test:integration --workspace=@carvd/api`

Run: `npm run lint --workspace=@carvd/website && npm run typecheck --workspace=@carvd/website && npm test --workspace=@carvd/website -- --run`

Run: `npm run lint --workspace=@carvd/desktop && npm run typecheck --workspace=@carvd/desktop && npm test --workspace=@carvd/desktop`

Expected: all checks PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/desktop/tests packages/desktop/scripts packages/api/README.md docs/runbooks CHANGELOG.md
git commit -m "test: qualify license api cutover"
```

### Task 8: Provision, Import, Release, and Immediately Cut Over Production

**Files:**

- Modify only if provisioning reveals documented configuration drift: `packages/api/package.json`, `packages/api/README.md`, `docs/runbooks/license-api-cutover.md`, `packages/desktop/src/main/license-public-keys.ts`

**Interfaces:**

- Consumes: tested API, migration scripts, desktop public-key trust set, and cutover runbook.
- Produces: deployed `api.carvd-studio.com`, reconciled production database, active Lemon Squeezy bridge, and a releasable desktop build using the new authority.

- [ ] **Step 1: Provision the real serverless dependencies**

Create/link the independent Vercel project for `packages/api`, provision Neon through the Vercel Marketplace, bind the custom domain, and pull environment variable names without displaying values.

- [ ] **Step 2: Generate and configure the production signing key**

Generate Ed25519 material locally through the audited helper. Store only the private key in protected Vercel environment configuration and commit only the public key with its `kid` to the desktop trust set.

- [ ] **Step 3: Deploy preview and run database migrations**

Verify health, negative/malformed request behavior, a test license activation, certificate verification, offline relaunch, and deactivation against preview infrastructure.

- [ ] **Step 4: Export and dry-run the authoritative Lemon Squeezy data**

Use an operator-created least-privilege Lemon Squeezy API key through environment input. Compare source/destination customer, order, license, status, activation-limit, and instance counts. Resolve every conflict before apply.

- [ ] **Step 5: Apply the production import and verify a backup restore point**

Run the idempotent apply twice, confirm the second run produces no duplicates, spot-check representative real keys without exposing them in output, and record the redacted reconciliation report.

- [ ] **Step 6: Configure the temporary Lemon Squeezy webhook bridge**

Subscribe the live store to `license_key_created`, `license_key_updated`, and `order_refunded`, verify a signed test delivery/replay, and confirm the existing website `order_created` analytics webhook remains active.

- [ ] **Step 7: Perform the production smoke test and immediate cutover**

Activate, relaunch offline, validate, and deactivate a controlled production test key. Then release the desktop build using `api.carvd-studio.com` and make the Carvd API authoritative immediately.

- [ ] **Step 8: Monitor the release and exercise rollback criteria**

Watch 5xx, signature failures, bridge failures, migration-pending counts, activation-limit conflicts, and support reports for the runbook-defined period. Keep Lemon Squeezy rollback routing available only as an emergency measure while it remains operational.

- [ ] **Step 9: Complete branch/PR workflow**

Run the final branch review, push a `codex/` feature branch, open a PR targeting `develop`, attach the PR to this task, and follow the repository's squash-merge/release process. Do not push directly to `develop` or `main`.

### Task 9: Resolve final licensing hardening findings

**Files:**

- Modify: `packages/api/src/database/schema.ts`, `packages/api/src/database/license.repository.ts`, `packages/api/src/database/commerce.repository.ts`
- Create: additive Drizzle migration and snapshot for legacy release tombstones
- Modify: `packages/api/scripts/import-legacy-licenses.ts`, `packages/api/src/licensing/dto/activate-license.dto.ts`
- Modify: `packages/desktop/src/main/license.ts`
- Test: corresponding API integration, CLI, HTTP-boundary, concurrency, and desktop main-process suites

- [ ] **Step 1: Persist release intent before a provider instance exists**

Write a failing database test that deactivates a known license with a not-yet-imported legacy instance, then imports that active instance and proves it remains inactive. Add a license-scoped tombstone and consume it during reconciliation without allocating an activation or spending replacement allowance.

- [ ] **Step 2: Close production-only trust boundaries**

Write failing tests proving a packaged desktop rejects the development key and a production import rejects test mode before opening persistence. Add the smallest guards using Electron's packaged state and `CARVD_DEPLOYMENT_ENV`.

- [ ] **Step 3: Reject PostgreSQL-invalid activation text**

Write failing HTTP tests for NUL in `deviceName` and `legacyInstanceId`, then reuse the bounded non-NUL validation already applied to deactivation.

- [ ] **Step 4: Scope reconciliation reads and row locks**

Write a database concurrency test that holds an unrelated license lock while reconciling a different manifest and proves reconciliation completes before the unrelated lock is released. Query and lock only incoming source identities, key collisions, affected grant siblings, and scoped activations while preserving refund and complete-snapshot semantics.

- [ ] **Step 5: Verify and review**

Run API lint, typecheck, build, complete database-backed tests, legacy CLI tests, desktop lint/typecheck/main tests, and the licensing end-to-end flow. Request an independent scoped review before the final whole-branch review.
