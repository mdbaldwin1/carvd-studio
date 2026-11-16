# Carvd License and Entitlements API Design

## Intent

Replace Carvd Studio's runtime dependency on Lemon Squeezy licensing before Lemon Squeezy stops processing transactions on March 31, 2027. Existing customers must keep their current license keys and perpetual desktop access. The first release must be inexpensive at very low traffic while establishing an entitlement model that can later represent optional cloud-sync, mobile, and web-app subscriptions without implementing those products now.

## Goals

- Import every existing Lemon Squeezy license without changing the customer-facing key.
- Move license activation, validation, and deactivation to a Carvd-owned API.
- Keep perpetual desktop access usable offline and resilient to API outages.
- Use scale-to-zero infrastructure with minimal operational overhead.
- Leave a documented commerce-ingestion boundary for a later Stripe Managed Payments cutover without inventing its unavailable migration/event contract.
- Model product access as entitlements so future subscription products do not require replacing the licensing foundation.
- Make the migration observable, repeatable, and reversible during a parallel-run period.

## Non-goals

- Cloud project sync, user accounts, mobile apps, or a web editor.
- Realtime collaboration, conflict resolution, or project file storage.
- Subscription checkout UI or a customer billing portal.
- Stripe checkout cutover, production Stripe webhook handling, and transactional license-key delivery. Those form a follow-up project after the December 2, 2026 migration tooling exposes the authoritative contract.
- A general-purpose administration application. Initial administration may use audited scripts and database tooling.
- Microservices, queues, Redis, or always-on compute.

## Anti-goals

- Do not make the desktop call Stripe directly.
- Do not require a successful network validation every few days for a perpetual license.
- Do not store searchable plaintext license keys.
- Do not couple the marketing website's release lifecycle to the licensing API.
- Do not prematurely choose cloud-sync authentication, object storage, or realtime infrastructure.

## Constraints

- Feature work targets `develop` and uses the repository's PR workflow.
- The API is TypeScript on the default Vercel Node.js Functions runtime.
- The API deploys independently from `packages/website` and is exposed through a stable `api.carvdstudio.com` origin.
- Persistent relational data uses serverless Postgres provisioned through the Vercel Marketplace; Neon is the initial recommendation.
- Existing Lemon Squeezy license keys remain valid verbatim.
- The desktop continues to work offline in accordance with the current product promise.
- Secrets and private signing material exist only in server-side environment configuration.

## Approaches Considered

### 1. Vercel Functions, Postgres, and signed offline certificates — selected

Create a small, independently deployed TypeScript API using Vercel Functions and a serverless Postgres database. Model access as entitlements, preserve existing license keys, and issue device-bound signed certificates after activation. This fits the existing Vercel deployment model, scales down when idle, minimizes operational work, and leaves a clean path to subscription entitlements.

### 2. Supabase as the full future application backend

Supabase could provide Postgres, authentication, storage, and realtime capabilities for a future cloud product. Selecting the full cloud platform now would couple the urgent license migration to features that may never be built. The entitlement schema remains portable to Supabase later if future requirements justify it.

### 3. AWS Lambda, API Gateway, and DynamoDB

This also scales to zero, but introduces an additional cloud control plane, IAM configuration, monitoring stack, and deployment workflow without a present benefit over the repository's existing Vercel footprint.

### 4. Third-party licensing SaaS

This would reduce initial implementation work but replace one critical licensing dependency with another and provide a weaker foundation for Carvd-specific future entitlements.

## System Boundaries

The first release is a modular monolith with three internal domains:

1. **Commerce ingestion** imports legacy Lemon Squeezy records behind an interface that a later Stripe webhook adapter can implement.
2. **Entitlements** translates imported purchases and manual grants into product-access records; later commerce adapters can add refunds and subscriptions.
3. **Licensing** activates devices against a qualifying entitlement and issues signed offline certificates.

These modules share one API deployment and one Postgres database. They are code boundaries, not independently deployed services.

```text
Lemon Squeezy export/API -----> legacy importer -----+
                                                    |
Future Stripe adapter ------------------------------+--> purchases/subscriptions
                                                            |
                                                            v
                                                       entitlements
                                                            |
                                                            v
Desktop <---- signed certificate ---- activate/validate/deactivate API
```

## Repository and Deployment Shape

Add a new `packages/api` workspace with its own tests, build configuration, database migrations, and Vercel project configuration. It deploys independently from `packages/website` while remaining in the monorepo. Shared request/response contracts that are needed by the desktop live in a small package-local contract module first; a separate shared workspace should be introduced only when duplication makes it necessary.

The public origin is configured in the desktop through an environment-specific API base URL, with production defaulting to `https://api.carvdstudio.com/v1`. Preview and test builds can use a local or preview origin. The stable custom domain permits the hosting implementation to change later without another desktop migration.

## Data Model

Use UUID primary keys and UTC timestamps. Provider IDs are stored as strings because external providers do not share identifier formats.

### `customers`

- `id`
- `email_normalized`
- `display_name`
- `stripe_customer_id` nullable and unique
- `created_at`, `updated_at`

### `products`

- `id`
- `code` unique, initially `carvd-studio`
- `name`

### `plans`

- `id`
- `product_id`
- `code` unique, initially `desktop-v1-perpetual`
- `billing_type`: `perpetual` or `subscription`

### `purchases`

- `id`
- `customer_id`
- `plan_id`
- `provider`: `lemonsqueezy`, `stripe`, or `manual`
- `provider_order_id`
- `status`: `paid`, `refunded`, `disputed`, or `void`
- `purchased_at`, `refunded_at` nullable
- unique constraint on `(provider, provider_order_id)`

### `entitlements`

- `id`
- `customer_id`
- `code`, initially `desktop_v1`
- `source_type`: `purchase`, `subscription`, or `manual`
- `source_id`
- `status`: `active`, `suspended`, or `revoked`
- `starts_at`, `ends_at` nullable
- unique constraint preventing duplicate entitlement grants from the same source

Future codes may include `cloud_sync`, `mobile_access`, and `web_app`, but the initial implementation must not contain behavior for them.

### `licenses`

- `id`
- `customer_id`
- `entitlement_id`
- `key_hmac` unique
- `key_last_four`
- `activation_limit`
- `status`: `active`, `disabled`, or `revoked`
- `source`
- `source_license_id` nullable
- `created_at`, `updated_at`

`key_hmac` is HMAC-SHA-256 using a dedicated server-side pepper. Plaintext keys may exist transiently during import or delivery but are never persisted in the primary database or application logs.

### `activations`

- `id`
- `license_id`
- `device_id_hash`
- `device_name`
- `legacy_instance_id` nullable
- `activated_at`
- `deactivated_at` nullable
- unique active activation per `(license_id, device_id_hash)`

Future subscription and webhook tables are added by the follow-up commerce project when their actual provider contracts are known; the initial schema does not create unused infrastructure.

## License Keys and Lookup

Existing keys are imported exactly as issued. New keys use cryptographically secure random bytes encoded in a human-usable format. Lookup trims surrounding ASCII whitespace, preserves all remaining bytes and case, computes `HMAC-SHA-256(pepper, normalizedKey)`, and queries `licenses.key_hmac`. This conservative rule avoids collapsing distinct legacy keys. Import reconciliation rejects and reports any normalized-key collision.

Logs may include a license UUID and last four characters but never the full key, HMAC pepper, signed certificate, customer email, or device identifier.

## Device Identity and Legacy Migration

The desktop generates and persists a random installation UUID. It must not derive the device identifier from a filesystem path or send a hardware fingerprint. The API stores only a keyed hash of the installation UUID.

Existing installations currently store a Lemon Squeezy instance ID. During the migration window, the activation request may include that legacy ID. If the license is valid and the activation limit permits it, the API registers the current installation and records the legacy ID for audit. Imported Lemon Squeezy activations count against the limit when available. If no imported instance matches, the license is already at its imported limit, and it has no Carvd activations yet, the API may grant exactly one recorded migration replacement activation. This one-time allowance favors a legitimate existing customer over perfect preservation of a possibly stale provider count and is never available again for that license.

## Signed Offline Certificate

Successful activation returns a signed, device-bound certificate containing:

- certificate format version
- license UUID
- installation UUID hash or stable device subject
- granted entitlement codes
- product/version scope, initially `carvd-studio:1.x`
- issued-at timestamp
- signing-key identifier

The API signs certificates with an asymmetric private key. The desktop embeds the corresponding public key and validates the certificate locally. Private signing material is never shipped in the desktop.

The perpetual `desktop_v1` certificate does not expire merely because the API is unavailable. Refunds and revocations prevent new activations and online recovery, but an already activated permanently offline installation cannot be remotely revoked. That tradeoff is explicit and matches the "pay once, own it forever" and offline-use promises.

Signing keys support rotation through a key identifier and a desktop trust set containing the active public key plus any still-valid previous public keys.

## Public API

All responses use JSON, a versioned `/v1` prefix, explicit schema validation, stable machine-readable error codes, and generic client-facing messages. Endpoints are rate-limit-ready but Redis is not required initially.

### `POST /v1/licenses/activate`

Accepts a license key, installation UUID, device display name, optional legacy instance ID, and client/version metadata. It validates the license and `desktop_v1` entitlement, returns an existing active activation idempotently, enforces the activation limit transactionally, records a new activation when allowed, and returns the signed certificate.

### `POST /v1/licenses/validate`

Supports migration diagnostics and explicit online refresh. It must not be required for ordinary launches after a valid offline certificate exists.

### `POST /v1/licenses/deactivate`

Accepts the license key plus installation UUID, marks the matching activation inactive idempotently, and frees an activation slot.

### Future commerce adapter

The first project defines an internal idempotent commerce-event interface and tests it with imported Lemon Squeezy purchases, but exposes no production Stripe webhook. A follow-up design will define Stripe event authentication, purchase/refund translation, new-key issuance, and customer delivery after the Managed Payments migration tooling and fulfillment options are available. No Stripe event names or delivery channel are invented in this project.

## Import and Reconciliation

Legacy import is an authenticated local/CI script, not a public administrative endpoint. Its stable input is a versioned normalized JSON manifest containing Lemon Squeezy customers, orders, license keys, product/variant mappings, and activation instances. Extraction adapters for an operator-provided Lemon Squeezy export or authenticated API response convert source data into that manifest. Representative redacted source samples are required before a source-specific extraction adapter is considered complete; the importer and its reconciliation logic can be implemented and tested against the normalized manifest first.

The import is repeatable and idempotent. It produces a reconciliation report containing source counts, inserted/updated/skipped counts, records missing required associations, duplicate/conflicting keys, and a sample of hashes checked against the destination. The report contains no full keys or secrets.

Before cutover:

1. Preserve an encrypted archival export of the Lemon Squeezy source data.
2. Run the import in a non-production environment and validate representative keys.
3. Run the production import and reconcile counts.
4. Dual-read or shadow-validate selected test licenses during a controlled parallel period without exposing keys in telemetry.
5. Ship the desktop update and monitor activation outcomes.
6. Begin the separately designed Stripe checkout and delivery project only after the new licensing path is verified.

## Desktop Changes

Replace the Lemon Squeezy-specific client with a provider-neutral license API client. Existing stored license keys remain in place. On first run after upgrade:

1. If a valid Carvd signed certificate is present, validate locally and continue.
2. Otherwise, use the stored license key and optional legacy instance ID to activate against the Carvd API.
3. Persist the returned activation identity and signed certificate using the app's existing secure local-storage conventions.
4. Fall back to a previously valid signed certificate during API outages.

If a pre-migration installation has a locally cached Lemon Squeezy license but no Carvd certificate and the Carvd API is unreachable, it continues honoring that legacy cache with a `migration_pending` marker until a migration attempt succeeds. This compatibility path is available only to installations that already held cached paid-license data before the upgrade; it cannot activate a new key or increase an activation count. After a Carvd certificate is issued, the legacy compatibility path is removed.

The upgrade must never replace a valid perpetual license with trial/free mode solely because the migration API is unreachable. User-facing copy must no longer promise that a key came from Lemon Squeezy.

## Security and Abuse Controls

- Make import and activation processing idempotent.
- Enforce activation limits inside a database transaction or equivalent atomic operation.
- Hash license lookup values and device identifiers with separate peppers.
- Keep signing keys, database credentials, and peppers in Vercel environment configuration.
- Validate request sizes and schemas; reject unexpected content types.
- Apply conservative per-IP and per-license throttling if traffic or abuse warrants it.
- Avoid returning customer or order data from public license endpoints.
- Record security-relevant actions with redacted identifiers.
- Back up the database and test restoration before Lemon Squeezy shutdown.

## Reliability and Operations

The API is stateless and safe for concurrent Vercel Function execution. Database access uses a serverless-compatible driver. Health checks verify process readiness without exposing database or secret details. Structured logs include request ids and internal record ids, never secrets.

The API should have alerts for sustained 5xx responses, failed imports, invalid-certificate activity above a normal background threshold, and activation-limit conflicts. A short operator runbook covers key rotation, import replay, manual entitlement correction, migration rollback, and database restore.

## Testing

- Unit tests for key normalization/HMAC, certificate signing and verification, entitlement decisions, and response redaction.
- Database integration tests for idempotent imports, concurrent activation limits, deactivation, disabled licenses, and revoked entitlements.
- Contract tests shared with the desktop for activate/validate/deactivate response shapes and stable error codes.
- Desktop tests for first migration, offline launch, invalid signature, wrong-device certificate, legacy instance migration, API outage, deactivation, and copy changes.
- End-to-end migration test from a normalized legacy manifest through entitlement creation, activation, local certificate validation, and offline relaunch.

## Rollout and Rollback

Deploy the API and database before changing production desktop traffic. Use environment-specific base URLs and test keys for preview validation. Release the desktop migration while Lemon Squeezy remains available and observe successful migrations. Checkout, new-key delivery, and the production Stripe commerce adapter proceed as a separately approved follow-up project.

Rollback means routing new desktop activations back to the previous endpoint only while Lemon Squeezy is operational; already issued Carvd certificates continue to validate locally. Database migrations must be additive during the migration window. The Lemon Squeezy export remains the recovery source until reconciliation and backups are verified.

## Future Extension Points

Future cloud products add authenticated accounts and additional entitlements without changing perpetual license semantics. Cloud project metadata may share Postgres, while project files belong in private object storage. Desktop, mobile, and web clients would authorize cloud requests through an account session and a live `cloud_sync` entitlement. Authentication provider, object storage, sync protocol, and conflict-resolution behavior remain separate future design decisions.

## Success Criteria

- Every reconciled Lemon Squeezy key activates through the Carvd API without being replaced.
- A migrated customer can relaunch the desktop offline using a locally verified Carvd certificate.
- Activation limits remain correct under concurrent requests.
- Repeated legacy imports do not create duplicate purchases, entitlements, licenses, or activations.
- The API can remain idle without an always-on compute charge.
- The desktop has no runtime dependency on Lemon Squeezy after cutover.
- The schema can represent a future subscription entitlement without altering existing perpetual-license records.
