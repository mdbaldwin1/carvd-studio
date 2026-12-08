# Carvd License and Entitlements API Design

## Intent

Replace Carvd Studio's runtime dependency on Lemon Squeezy licensing before Lemon Squeezy stops processing transactions on March 31, 2027. Existing customers must keep their current license keys and perpetual desktop access. The first release must be inexpensive at very low traffic while establishing an entitlement model that can later represent optional cloud-sync, mobile, and web-app subscriptions without implementing those products now.

## Goals

- Import every existing Lemon Squeezy license without changing the customer-facing key.
- Move license activation, validation, and deactivation to a Carvd-owned API.
- Cut production licensing over immediately after import reconciliation and release verification, without a prolonged dual-runtime period.
- Keep perpetual desktop access usable offline and resilient to API outages.
- Use scale-to-zero infrastructure with minimal operational overhead.
- Leave a documented commerce-ingestion boundary for a later Stripe Managed Payments cutover without inventing its unavailable migration/event contract.
- Model product access as entitlements so future subscription products do not require replacing the licensing foundation.
- Make the migration observable, repeatable, and reversible through import verification and a narrowly scoped emergency rollback, without a prolonged parallel-runtime period.

## Non-goals

- Cloud project sync, user accounts, mobile apps, or a web editor.
- Realtime collaboration, conflict resolution, or project file storage.
- Subscription checkout UI or a customer billing portal.
- Stripe checkout cutover, production Stripe webhook handling, and Stripe-based transactional license-key delivery. Those form a follow-up project after the December 2, 2026 migration tooling exposes the authoritative contract.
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
- The API is a NestJS TypeScript modular monolith using the default Express adapter on the default Vercel Node.js Functions runtime.
- Vercel's zero-configuration NestJS detection packages the application as one scale-to-zero Function; the project does not split routes into separate Functions.
- The API deploys independently from `packages/website` and is exposed through a stable `api.carvd-studio.com` origin.
- Persistent relational data uses serverless Postgres provisioned through the Vercel Marketplace; Neon is the initial recommendation.
- Existing Lemon Squeezy license keys remain valid verbatim.
- The desktop continues to work offline in accordance with the current product promise.
- Secrets and private signing material exist only in server-side environment configuration.

## Approaches Considered

### 1. NestJS on Vercel Functions, Postgres, and signed offline certificates — selected

Create a small, independently deployed NestJS modular monolith using the default Express adapter, Vercel's zero-configuration framework detection, and a serverless Postgres database. Vercel packages the NestJS application as one Function, preserving scale-to-zero behavior without per-route Function files or custom routing configuration. Model access as entitlements, preserve existing license keys, and issue device-bound signed certificates after activation. This fits the existing Vercel deployment model, gives the licensing and commerce boundaries explicit modules, and leaves a clean path to subscription entitlements.

### 2. Supabase as the full future application backend

Supabase could provide Postgres, authentication, storage, and realtime capabilities for a future cloud product. Selecting the full cloud platform now would couple the urgent license migration to features that may never be built. The entitlement schema remains portable to Supabase later if future requirements justify it.

### 3. AWS Lambda, API Gateway, and DynamoDB

This also scales to zero, but introduces an additional cloud control plane, IAM configuration, monitoring stack, and deployment workflow without a present benefit over the repository's existing Vercel footprint.

### 4. Third-party licensing SaaS

This would reduce initial implementation work but replace one critical licensing dependency with another and provide a weaker foundation for Carvd-specific future entitlements.

## System Boundaries

The first release is a NestJS modular monolith. Its application modules are:

1. **Health** exposes only non-secret process readiness.
2. **Licensing** owns activation, validation, deactivation, public license contracts, and signed offline-certificate issuance.
3. **Entitlements** decides whether a purchase or manual grant authorizes a product capability.
4. **Commerce** owns the legacy import pipeline, the temporary Lemon Squeezy webhook bridge, and the provider-neutral boundary for a future Stripe adapter.
5. **Database** provides the Drizzle schema, Neon client, migrations, and transactional repositories to the domain modules.
6. **Security** owns license-key and device HMACs, certificate signing, redaction helpers, and server-only key material access.

These modules share one NestJS application, one Vercel Function, and one Postgres database. They are dependency-injected code boundaries, not independently deployed services.

```text
Lemon Squeezy export/API -----> legacy importer -----+
                                                    |
Temporary Lemon Squeezy webhook -------------------+--> purchases/licenses
Future Stripe adapter ------------------------------+
                                                            |
                                                            v
                                                       entitlements
                                                            |
                                                            v
Desktop <---- signed certificate ---- activate/validate/deactivate API
```

## Repository and Deployment Shape

Add a new `packages/api` workspace with its own NestJS bootstrap, tests, build configuration, and database migrations. It deploys independently from `packages/website` while remaining in the monorepo. Vercel uses zero-configuration NestJS detection to deploy the compiled application as one default Node.js Function; do not add per-route `api/` entrypoints or custom rewrites merely to create the public routes. Shared request/response contracts that are needed by the desktop live in the licensing module first; a separate shared workspace should be introduced only when duplication makes it necessary.

`AppModule` composes `HealthModule`, `LicensingModule`, `EntitlementsModule`, `CommerceModule`, `DatabaseModule`, and `SecurityModule`. The default Express adapter is initialized with raw-body capture enabled so webhook signature verification receives the exact request bytes while ordinary JSON DTOs still use Nest parsing and validation.

Bootstrap applies a global `v1` prefix, a strict global validation pipe that transforms approved DTO fields and rejects unknown fields, one stable exception/error envelope, request-id middleware that accepts only a valid bounded incoming id or generates a new one, `Cache-Control: no-store` for API responses, and conservative request-body limits. The body-size limit must be enforced before expensive parsing or domain work and raw webhook bytes must never be logged.

The public origin is configured in the desktop through an environment-specific API base URL, with production defaulting to `https://api.carvd-studio.com/v1`. Preview and test builds can use a local or preview origin. The stable custom domain permits the hosting implementation to change later without another desktop migration.

## Data Model

Use UUID primary keys and UTC timestamps. Provider IDs are stored as strings because external providers do not share identifier formats.

### `customers`

- `id`
- `email_hash`
- `display_name`
- `stripe_customer_id` nullable and unique
- `created_at`, `updated_at`

Customer email is never stored reversibly. `email_hash` is HMAC-SHA-256 using the license-key pepper over `customer-email\0` followed by the trimmed, lowercased email. Provider customer IDs determine stable internal UUIDs, so different provider customers may share an email hash.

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
- `source_updated_at` nullable, authoritative provider timestamp at microsecond precision; compared transactionally to reject stale or contradictory equal-version reconciliation
- `source_instances_updated_at` nullable, independent complete-export observation watermark; scoped instance reconciliation is ordered separately from license updates
- `migration_replacement_used_at` nullable, permanently records consumption of the one-time migration allowance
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
- `carvd_activated_at` nullable, distinguishes imported instances from current or historical Carvd activations
- unique active activation per `(license_id, device_id_hash)`

Imported instances hash `legacy-instance\0` plus the provider instance ID using the device-ID pepper. `legacy_instance_id` remains an opaque provider audit ID, never a desktop installation UUID.

### `provider_events`

- `id`
- `provider`
- `event_fingerprint`
- `event_type`
- `resource_id`
- `payload_sha256`
- `received_at`, `processed_at` nullable
- unique constraint on `(provider, event_fingerprint)`

This table deduplicates temporary Lemon Squeezy webhook retries without retaining raw payment or license payloads. Future subscription tables are added by the follow-up commerce project when their actual contracts are known.

## License Keys and Lookup

Existing keys are imported exactly as issued. New keys use cryptographically secure random bytes encoded in a human-usable format. Lookup trims surrounding ASCII whitespace, preserves all remaining bytes and case, computes `HMAC-SHA-256(pepper, normalizedKey)`, and queries `licenses.key_hmac`. This conservative rule avoids collapsing distinct legacy keys. Import reconciliation rejects and reports any normalized-key collision.

Logs may include a license UUID and last four characters but never the full key, HMAC pepper, signed certificate, customer email, or device identifier.

## Device Identity and Legacy Migration

The desktop generates and persists a random installation UUID. It must not derive the device identifier from a filesystem path or send a hardware fingerprint. The API stores only a keyed hash of the installation UUID.

Task 6 contract ruling: database `device_id_hash` remains server-only `HMAC-SHA-256(DEVICE_ID_HMAC_PEPPER, lowercase installation UUID)`. The signed certificate's `deviceSubject` is instead lowercase hex `SHA-256("carvd-installation-v1\0" + lowercase installation UUID)`, where `\0` is one NUL byte and UTF-8 encodes the input. Both API and desktop can recompute this domain-separated public binding without exposing the pepper or database HMAC. Installation UUIDs are random v4 UUIDs (122 random bits), not low-entropy user identifiers. A certificate copied to an installation with a different UUID fails local verification. Copying the entire installation profile, including the random identity, remains outside this software-only binding's guarantees.

Independent literal compatibility vectors, exercised by both API and desktop tests:

| Canonical installation UUID            | Certificate deviceSubject                                          |
| -------------------------------------- | ------------------------------------------------------------------ |
| `991e3058-70f6-4d37-81af-50ba9bff07cc` | `8787a3dfc27016efec737a468c8a1a92491710e26cb22524f08026f5622033c0` |
| `271376e6-f9fe-43b5-89fd-29a9579d777c` | `eeae11f2c7ae3bf25b494facfb28e76c5045dbf1807ca90f13d99dc871a8fe22` |

Existing installations currently store a Lemon Squeezy instance ID. During the migration window, the activation request may include that legacy ID. If the license is valid and the activation limit permits it, the API registers the current installation and records the legacy ID for audit. Imported Lemon Squeezy activations count against the limit when available. If no imported instance matches, the license is already at its imported limit, and it has no Carvd activations yet, the API may grant exactly one recorded migration replacement activation. This one-time allowance favors a legitimate existing customer over perfect preservation of a possibly stale provider count and is never available again for that license.

## Signed Offline Certificate

Successful activation returns a signed, device-bound certificate containing:

- certificate format version
- license UUID
- public domain-separated installation binding in `deviceSubject`, as defined above (never the database HMAC)
- granted entitlement codes
- product/version scope, initially `carvd-studio:1.x`
- issued-at timestamp
- signing-key identifier

The API signs certificates with an asymmetric private key. The desktop embeds the corresponding public key and validates the certificate locally. Private signing material is never shipped in the desktop.

The perpetual `desktop_v1` certificate does not expire merely because the API is unavailable. Refunds and revocations prevent new activations and online recovery, but an already activated permanently offline installation cannot be remotely revoked. That tradeoff is explicit and matches the "pay once, own it forever" and offline-use promises.

Signing keys support rotation through a key identifier and a desktop trust set containing the active public key plus any still-valid previous public keys.

## Public API

All responses use JSON, the NestJS global `/v1` prefix, DTO validation through the strict global validation pipe, stable machine-readable error codes, and generic client-facing messages. A global exception filter supplies the common error envelope and request id. Request-id and body-size protections apply to every route, with a narrowly configured raw-body path for signed webhooks. Endpoints are rate-limit-ready but Redis is not required initially.

### `POST /v1/licenses/activate`

Accepts a license key, installation UUID, device display name, optional legacy instance ID, and client/version metadata. It validates the license and `desktop_v1` entitlement, returns an existing active activation idempotently, enforces the activation limit transactionally, records a new activation when allowed, and returns the signed certificate.

### `POST /v1/licenses/validate`

Supports migration diagnostics and explicit online refresh. It must not be required for ordinary launches after a valid offline certificate exists.

### `POST /v1/licenses/deactivate`

Accepts the license key plus installation UUID, marks the matching activation inactive idempotently, and frees an activation slot.

### `POST /v1/webhooks/lemonsqueezy`

Provides a temporary bridge while the public checkout still creates licenses in Lemon Squeezy. It verifies `X-Signature` against the unmodified raw request body before parsing. It accepts `license_key_created`, `license_key_updated`, and `order_refunded`; upserts the related customer, purchase, entitlement, and license records; disables or revokes access when the authoritative Lemon Squeezy record requires it; and returns success without side effects for unsupported event types. Processing is idempotent by provider resource id plus a deterministic fingerprint of event name, resource update time, and payload hash.

Lemon Squeezy remains responsible for delivering keys from purchases made through its checkout during this bridge period. The bridge is removed after the separately designed Stripe checkout and key-delivery cutover.

### Future commerce adapter

The first project defines an internal idempotent commerce-event interface and tests it with imported Lemon Squeezy purchases, but exposes no production Stripe webhook. A follow-up design will define Stripe event authentication, purchase/refund translation, new-key issuance, and customer delivery after the Managed Payments migration tooling and fulfillment options are available. No Stripe event names or delivery channel are invented in this project.

## Import and Reconciliation

Legacy import is an authenticated local/CI script, not a public administrative endpoint. Its stable input is a versioned normalized JSON manifest containing Lemon Squeezy customers, orders, license keys, product/variant mappings, and activation instances. Extraction adapters for an operator-provided Lemon Squeezy export or authenticated API response convert source data into that manifest. Representative redacted source samples are required before a source-specific extraction adapter is considered complete; the importer and its reconciliation logic can be implemented and tested against the normalized manifest first.

Order refunds, license versions, and complete instance snapshots reconcile independently under the same transaction and locks. Full refunds are terminal and revoke every associated license/grant, even when the license timestamp is unchanged; partial-refund history preserves perpetual access. Only explicit `instanceSnapshot` metadata from a verified provider export authorizes scoped instance deletion. Its observation start and license-ID scope use a separate microsecond database watermark. Missing provider-owned instances are deactivated; Carvd native/migrated activation history remains protected. Partial webhook or legacy snapshots never infer deletion or overwrite an established complete instance snapshot. Activation limits are validated against PostgreSQL's positive integer range before dry-run or apply.

The import is repeatable and idempotent. It produces a reconciliation report containing source counts, inserted/updated/skipped counts, records missing required associations, duplicate/conflicting keys, and a sample of hashes checked against the destination. The report contains no full keys or secrets.

Before cutover:

1. Preserve an encrypted archival export of the Lemon Squeezy source data.
2. Run the import in a non-production environment and validate representative keys.
3. Run the production import and reconcile counts.
4. Configure and verify the temporary signed Lemon Squeezy webhook bridge so purchases made after the import are synchronized.
5. Shadow-validate representative test licenses without exposing keys in telemetry.
6. Release the desktop update and immediately make the Carvd API authoritative for production activation, validation, and deactivation.
7. Monitor the immediate cutover and retain a narrowly scoped rollback route only while Lemon Squeezy remains operational.
8. Begin the separately designed Stripe checkout and delivery project after the new licensing path is stable.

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
- Verify temporary Lemon Squeezy webhook signatures against the raw request body and deduplicate retries.
- Enforce activation limits inside a database transaction or equivalent atomic operation.
- Hash license lookup values and device identifiers with separate peppers.
- Keep signing keys, database credentials, and peppers in Vercel environment configuration.
- Validate request sizes and schemas; reject unexpected content types.
- Apply conservative per-IP and per-license throttling if traffic or abuse warrants it.
- Avoid returning customer or order data from public license endpoints.
- Record security-relevant actions with redacted identifiers.
- Back up the database and test restoration before Lemon Squeezy shutdown.

## Reliability and Operations

The NestJS application is stateless and safe for concurrent execution inside its single Vercel Function. Database access uses Drizzle with Neon's serverless-compatible driver and is provided through `DatabaseModule`. Health checks verify process readiness without exposing database or secret details. Structured logs include validated/generated request ids and internal record ids, never secrets or raw webhook bodies.

The API should have alerts for sustained 5xx responses, failed imports, failed Lemon Squeezy bridge events, invalid-certificate activity above a normal background threshold, and activation-limit conflicts. A short operator runbook covers key rotation, import replay, webhook replay, manual entitlement correction, immediate-cutover rollback, and database restore.

## Testing

- Unit tests for NestJS providers covering key normalization/HMAC, certificate signing and verification, entitlement decisions, and response redaction.
- Database integration tests for idempotent imports, duplicate Lemon Squeezy bridge events, concurrent activation limits, deactivation, disabled licenses, refunds, and revoked entitlements.
- Nest application tests with the default Express adapter and Supertest for the global prefix, DTO validation, error envelope, request ids, body limits, raw-body signature verification, and activate/validate/deactivate contracts.
- Contract tests shared with the desktop for activate/validate/deactivate response shapes and stable error codes.
- Desktop tests for first migration, offline launch, invalid signature, wrong-device certificate, legacy instance migration, API outage, deactivation, and copy changes.
- End-to-end migration test from a normalized legacy manifest through entitlement creation, activation, local certificate validation, and offline relaunch.

## Rollout and Rollback

Deploy the API and database before changing production desktop traffic. Use environment-specific base URLs and test keys for preview validation. Import and reconcile production records, enable the temporary Lemon Squeezy webhook bridge, perform the smoke test, then release the desktop migration and make the Carvd API authoritative immediately. There is no planned prolonged parallel-runtime period. Checkout, new-key delivery, and the production Stripe commerce adapter proceed as a separately approved follow-up project.

Rollback means routing new desktop activations back to the previous endpoint only while Lemon Squeezy is operational; already issued Carvd certificates continue to validate locally. Rollback is an emergency option, not a parallel operating mode. Database migrations must be additive during the migration window. The Lemon Squeezy export remains the recovery source until reconciliation and backups are verified.

## Future Extension Points

Future cloud products add authenticated accounts and additional entitlements without changing perpetual license semantics. Cloud project metadata may share Postgres, while project files belong in private object storage. Desktop, mobile, and web clients would authorize cloud requests through an account session and a live `cloud_sync` entitlement. Authentication provider, object storage, sync protocol, and conflict-resolution behavior remain separate future design decisions.

## Success Criteria

- Every reconciled Lemon Squeezy key activates through the Carvd API without being replaced.
- A migrated customer can relaunch the desktop offline using a locally verified Carvd certificate.
- Activation limits remain correct under concurrent requests.
- Repeated legacy imports do not create duplicate purchases, entitlements, licenses, or activations.
- A Lemon Squeezy purchase made after the initial import is synchronized into the Carvd database before its key is used against the Carvd API.
- The API can remain idle without an always-on compute charge.
- The desktop has no runtime dependency on Lemon Squeezy after cutover.
- The schema can represent a future subscription entitlement without altering existing perpetual-license records.

## Post-review hardening

The deactivation boundary records release intent even when a retained Lemon Squeezy instance has not reached the database yet. A license-scoped legacy release tombstone is consumed by later provider reconciliation so a late instance is inserted inactive and cannot strand a seat. Tombstones never create active records or consume migration replacement allowance.

Packaged desktop builds never honor the development test key, regardless of runtime environment variables. Operator imports reject test-mode manifests whenever the deployment environment is production, before database initialization. Public activation text must be representable by PostgreSQL and therefore excludes NUL.

Commerce reconciliation retains the global commerce advisory lock for ordering provider mutations, but database reads and row locks are scoped to incoming source IDs, key hashes, affected purchases/grants, snapshot licenses, and their activations. Unrelated license rows must remain available to activation and deactivation transactions while reconciliation is in progress.
