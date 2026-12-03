# Carvd licensing API

This private workspace is a NestJS modular monolith (default Express adapter), deployed independently from the marketing site. Health, licensing, entitlements, commerce, database, and security share one application and one zero-config Vercel Node.js Function. `src/main.ts` is the detected entrypoint; do not add per-route Functions, rewrites, or a custom build adapter. [NestJS deployment reference](https://vercel.com/docs/frameworks/backend/nestjs).

## Local development

Use the repository Node version (`.nvmrc`, Node 22+) and `npm ci` at the repository root. Supply server variables through an untracked environment loader or password manager; the scripts do not automatically load `.env` files. With a dedicated development Neon branch configured:

```sh
npm run dev --workspace=@carvd/api
curl --fail http://localhost:3000/v1/health
npm run build --workspace=@carvd/api
npm run start --workspace=@carvd/api
```

Run dev and start separately. `PORT` optionally selects the local listener. Plain HTTP is only the local Nest listener; desktop transport always requires HTTPS. Health proves process readiness, not database/signing readiness. Exercise activation to verify those dependencies.

| Environment name                  | Consumer / purpose                                                                                                                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                    | API/importer/migrator: dedicated Neon Postgres connection                                                                                                 |
| `LICENSE_KEY_HMAC_PEPPER`         | API/importer: stable key and normalized customer-email HMAC                                                                                               |
| `FIELD_ENCRYPTION_ACTIVE_VERSION` | Key version used for new encrypted customer emails and license keys                                                                                       |
| `FIELD_ENCRYPTION_KEY_RING`       | Protected JSON array of unique `[version, base64Key]` pairs. Each key is 32 random bytes in standard padded Base64. Retain older versions for decryption. |
| `DEVICE_ID_HMAC_PEPPER`           | API/importer: separate stable installation/legacy-instance HMAC                                                                                           |
| `LICENSE_SIGNING_KEY_ID`          | API: active public trust-set key ID                                                                                                                       |
| `LICENSE_SIGNING_PRIVATE_KEY`     | API: Ed25519 PKCS8 PEM, literal newlines                                                                                                                  |
| `LEMONSQUEEZY_WEBHOOK_SECRET`     | API: exact raw-body bridge signature verification                                                                                                         |
| `LEMON_SQUEEZY_API_KEY`           | API bridge/export: read-only provider Admin API access                                                                                                    |
| `LEMON_SQUEEZY_PRODUCT_MAPPINGS`  | API bridge/export: explicit JSON product/variant mapping array                                                                                            |
| `LEGACY_TEST_MODE`                | API bridge/import/export: explicit `true` or `false`; production bridge rejects test mode                                                                 |
| `CARVD_DEPLOYMENT_ENV`            | API bridge: validated `production`, `preview`, `development`, or `test` deployment boundary                                                               |
| `VERCEL_ENV`                      | API bridge: validated platform fallback (`production`, `preview`, `development`); must match explicit boundary when both exist                            |
| `TEST_DATABASE_URL`               | Tests only: disposable `127.0.0.1` database whose name ends `_test`                                                                                       |
| `NODE_ENV`, `PORT`                | Node runtime optimization and optional local port; never the commerce environment boundary                                                                |
| `MAIN_VITE_LICENSE_API_URL`       | Unpackaged desktop build override only; HTTPS required                                                                                                    |
| `LICENSE_API_WEBHOOK_URL`         | Website: HTTPS destination ending `/v1/webhooks/lemonsqueezy`                                                                                             |
| `LEMON_SQUEEZY_WEBHOOK_SECRET`    | Website: must match API's differently spelled webhook-secret variable                                                                                     |

Mapping schema is `[{"productId":"provider-product-id","variantId":"provider-variant-id","productCode":"carvd-studio","planCode":"desktop-v1-perpetual"}]`; replace identifiers with reviewed provider IDs. No credential or production value belongs in this README.

Set `CARVD_DEPLOYMENT_ENV=preview` and `LEGACY_TEST_MODE=true` for an isolated preview rehearsal, including when the hosted runtime uses `NODE_ENV=production`. Set `CARVD_DEPLOYMENT_ENV=production` and `LEGACY_TEST_MODE=false` for production. Outside hosting, explicitly choose `development` or `test`; there is no fallback to `NODE_ENV`. The bridge may use the platform's validated [VERCEL_ENV](https://vercel.com/docs/environment-variables/system-environment-variables#VERCEL_ENV) when the explicit variable is absent. Missing, invalid, or conflicting deployment settings return unavailable for supported webhooks; authenticated unsupported events remain configuration-independent no-ops. Matching test/live mode is required in every deployment; production deployments reject test mode entirely. Health remains lazy and does not establish configuration readiness.

## Stripe Checkout

The Checkout API accepts one perpetual desktop license with three device slots. Clients send `POST /v1/checkout/sessions` with a fresh random UUID in `Idempotency-Key` and a JSON body such as `{"offering":"desktop-v1-perpetual"}`. An optional `referralToken` may contain an opaque token. The first-party referral cookie supplies attribution for normal browser purchases. An unusable referral leaves the purchase available. A successful response contains the Stripe-hosted `url`. Reuse the same key and body when retrying a checkout attempt. A conflicting or expired attempt returns 409. A database-backed limit permits 20 attempts per minute per hashed client address. Vercel supplies the client address in hosted deployments. Other hosts use the network peer address.

| Server setting                | Value                                                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STRIPE_SECRET_KEY`           | Protected Stripe API key for the deployment mode, with Checkout Session create/read and line item, Price, PaymentIntent, Refund and Dispute read access |
| `STRIPE_WEBHOOK_SECRET`       | Signing secret for this deployment's Stripe webhook endpoint                                                                                            |
| `STRIPE_DESKTOP_PRODUCT_ID`   | Approved perpetual desktop Stripe product, for example `prod_example`                                                                                   |
| `STRIPE_DESKTOP_PRICE_ID`     | One-time price for that product, for example `price_example`                                                                                            |
| `STRIPE_DESKTOP_UNIT_AMOUNT`  | Expected positive, fixed amount in minor units, for example `9999`                                                                                      |
| `STRIPE_DESKTOP_CURRENCY`     | Expected lowercase base currency, for example `usd`                                                                                                     |
| `STRIPE_CHECKOUT_SITE_ORIGIN` | Exact website origin, for example `https://preview.example.com`. Return paths are `/checkout/success` and `/checkout/cancel`.                           |

Stripe Managed Payments must be enabled for the account and eligible product. Before returning a payable URL, the API retrieves the active one-time Price and validates its product, fixed unit amount, and currency against the purchase intent. Checkout requests set `managed_payments.enabled`. Production requires a live-mode key and signed live-mode events. Other deployments require test mode. On receipt of a supported event, the API retrieves the corresponding Checkout Session, including its line items and payment. The original price/product mapping survives configuration changes. Purchases record the settled total, net product amount excluding tax, currency and cumulative refund in integer minor units.

A signed paid Checkout completion or asynchronous success grants one license. A partial refund preserves access, a full refund revokes access, and an open dispute suspends access. The API reads current refund records on each adjustment and removes failed or canceled refunds from the settled total. A lost dispute revokes access. An authoritative late win restores eligible access. Previously replaced or administratively revoked keys stay revoked. Event markers, customer recovery data, purchase, entitlement, encrypted key and issuance audit commit together. Delivery and storefront cutover are separate rollout steps.

## Schema and legacy migration

Commit generated SQL migrations. Against a selected remote development/preview database (never a test suite target):

```sh
npm run db:migrate --workspace=@carvd/api -- --database-env DATABASE_URL
```

Load `DATABASE_URL` through protected environment input; credentials never belong in arguments, shell history, or npm banners. Only `DATABASE_URL` and `TEST_DATABASE_URL` are accepted selector names. The migrator uses Neon's WebSocket/TLS connection. A vanilla loopback PostgreSQL server needs the test WebSocket helper; selecting its environment variable does not install a proxy. Selecting `TEST_DATABASE_URL`, or having it set, requires a disposable loopback `_test` target; unset it for reviewed remote migrations.

The exporter emits a sensitive normalized v1 JSON manifest to stdout. The importer consumes exactly one bounded JSON document and emits only redacted counts/conflicts. npm banners corrupt the pipeline, so use `--silent` on both sides, with shell pipeline failure detection:

```sh
set -o pipefail
npm --silent run legacy:export --workspace=@carvd/api | npm --silent run legacy:import --workspace=@carvd/api -- --dry-run
npm --silent run legacy:import --workspace=@carvd/api -- --dry-run < "$CARVD_MANIFEST_PATH"
npm --silent run legacy:import --workspace=@carvd/api -- --apply < "$CARVD_MANIFEST_PATH"
```

`CARVD_MANIFEST_PATH` is an operator shell variable pointing to an encrypted-at-rest, access-restricted untracked manifest. Review dry-run/reconciliation before apply. Imports are transactional and replayable; retain the same peppers and exact key case. The CLI is not a public administration endpoint. See the [cutover runbook](../../docs/runbooks/license-api-cutover.md) for production ordering, backups, limitations, and recovery.

Both dry-run and apply require a configured active encryption version and key ring, including when the manifest and database are empty. The recovery counts in the CLI report cover all stored customers and licenses, including records outside the input manifest. A nonzero count fails the release gate. Reapply the archived manifest to backfill missing values whose HMACs match. Investigate authentication or HMAC mismatches before retrying; these abort the transaction. A partial backfill can commit its matching rows while the gate still reports gaps elsewhere.

Migration 0008 records which license suffixes are safe for support to display and search. After upgrading a database with imported licenses, apply the verified archived manifest to restore suffixes for keys longer than four characters. Imported suffixes stay hidden until this check succeeds. Carvd-issued version 1 licenses retain their visible suffix through the migration.

Ordinary support customer responses use an empty display name when the imported value contains an address. An eligible administrator whose sensitive command requires fresh TOTP receives HTTP 403 with `Carvd-Auth-Challenge: recent-totp`. Other 403 responses close the website administration workspace.

PostgreSQL admits up to 12 new sensitive commands of each kind per administrator in a rolling minute. Key and email reveal, resend, complimentary issuance and affiliate invitation also allow three attempts per target and action across administrators. An invitation targets the normalized recipient address. Business failures consume an attempt. Reusing a completed idempotency receipt consumes no additional capacity. A new request over a limit returns HTTP 429.

## Tests and disposable database policy

```sh
npm run lint --workspace=@carvd/api
npm run typecheck --workspace=@carvd/api
npm test --workspace=@carvd/api -- --run
npm run test:integration --workspace=@carvd/api
npm run test:e2e --workspace=@carvd/api
npm run test:e2e --workspace=@carvd/desktop -- tests/e2e/license-trial-lifecycle.spec.ts tests/e2e/data-license-matrix.spec.ts --workers=1
```

`npm run test:license --workspace=@carvd/desktop` is the focused licensing/data-flow shortcut using the same fixture.

Set `TEST_DATABASE_URL` to a migrated disposable PostgreSQL database for the full API, integration and HTTP end-to-end commands. The integration command requires it at startup. The other two skip database-backed cases when it is absent. Database tests truncate tables. The helper rejects every remote host and every non-`_test` database. Never point tests at Neon, customer data, or an existing local database. Create a new loopback cluster, apply the committed SQL with `psql -v ON_ERROR_STOP=1 -f`, run tests, then stop/remove that exact cluster. Run API unit/integration suites serially when they share a cluster.

CI runs API lint, type checking, build, the full suite, and the integration suite against a disposable loopback PostgreSQL service with synthetic credentials. The test-only WebSocket helper proxies only to that validated local target. Each licensing Playwright attempt allocates fresh synthetic customer/order/license/instance identities, so retries, repeats, and parallel workers cannot inherit another attempt's revocation, outage mode, counters, or activation history.

The desktop E2E command automates its own isolated cluster, ephemeral Ed25519 signing pair, short-lived HTTPS server certificate and CA, normalized synthetic manifest dry-run/apply/replay, and real Nest service. Prerequisites on PATH: PostgreSQL tools (`initdb`, `pg_ctl`, `createdb`, `psql`) and OpenSSL 3. `NODE_EXTRA_CA_CERTS` trusts only the generated CA for launched test processes. No global trust store is modified. Synthetic outages destroy the local socket; production HTTPS and redirect restrictions are unchanged. Teardown stops the fixture and database and removes their temporary directory. Test profiles deny analytics consent. Do not run licensing specs directly with Playwright: they require the runner.

The explicit `CARVD_LICENSE_E2E_BUILD` flag selects the test-only public trust alias; `CARVD_E2E_LICENSE_PUBLIC_KEY` and `CARVD_E2E_LICENSE_URL` are ignored by ordinary builds. The E2E build validates an Ed25519 public key and loopback HTTPS URL. These names and `CARVD_E2E_TLS_KEY`/`CARVD_E2E_TLS_CERT` are harness internals, never production settings. Signing material remains in the fixture child process environment. Production packaging uses an ordinary rebuild; `npm run verify:production-analytics-boundary --workspace=@carvd/desktop` checks both analytics and licensing test markers are absent.

## Security and operations

Ordinary API requests use strict DTOs and a 16 KiB body limit. Stripe webhooks have a 1 MiB raw body limit for dispute evidence. Responses carry request IDs, `Cache-Control: no-store`, redacted stable errors, and no redirects. Webhooks authenticate exact raw bytes before parsing; see [bridge contract](src/commerce/README.md). Never enable request-body capture in hosting logs, tracing, analytics, or error tooling. No key, certificate, private key, pepper, customer email, installation UUID, manifest, or raw webhook body belongs in telemetry, command arguments, logs, or tracked artifacts. Secret variables belong only on the server, never under `VITE_` or in the desktop bundle.

Task 8 must provision the independent Vercel project with Root Directory `packages/api`, attach separate Neon preview/production branches through Marketplace, configure environment scopes, verify one detected Nest Function, and connect `api.carvd-studio.com`. No production resource is provisioned by this code. The desktop production public trust set is intentionally empty until Task 8 and blocks release until populated with the matching public key and key ID. Private signing keys are never shipped. There is no implemented `generate-signing-key.ts`; use the exact OpenSSL workflow in the runbook.

### License delivery

Apply migration 0011 before enabling Stripe checkout. A signed paid purchase commits one outbox record with its license and entitlement. Support resend uses the existing audited command and inserts a distinct delivery for each new idempotency key. Pending rows reference recoverable encrypted records and bind the original normalized recipient by HMAC.

The API project schedules `GET /v1/cron/license-delivery` every five minutes. Configure a separate 32–256 character printable, non-whitespace `CRON_SECRET` in that project. Vercel Cron supplies it as a bearer credential. Use an environment and hosting plan that supports this frequency. For rehearsal, invoke the endpoint against the isolated deployment with its own bearer credential. Configure `AUTH_SMTP_URL` as an SMTPS endpoint with optional encoded credentials and `AUTH_EMAIL_FROM` as a single mailbox. Cron also requires the field encryption ring and the license HMAC pepper. A configuration failure returns 503 before a worker claims jobs.

Each run claims up to five messages with four-minute leases and sends them concurrently. Transient failures become eligible after one minute, doubling per attempt. A Stripe dispute or full refund holds pending delivery for the current key. A dispute win or refund correction resumes that same job when access returns. Eight unsuccessful attempts, a permanently rejected recipient, a replaced or administratively revoked key, another inactive license, or a changed recipient end the job. Monitor the aggregate counts returned by cron and group `delivery_outbox` by status for queue depth. Investigate old pending rows and terminal failures, correct the underlying configuration or customer record, then use support resend. Older terminal failures do not record whether the cause was an inactive license or a mail failure. After restoring access, check the original delivery ID against the mail provider’s acceptance records and confirm the current recipient before authorizing a support resend. An ambiguous or accepted delivery requires an operator decision. The worker uses a stable SMTP Message-ID for each job. A crash after SMTP acceptance can cause another copy with the same Message-ID when the lease expires.

The checkout return page reads only `GET /v1/checkout/status` with the original UUID in the `Idempotency-Key` header. Only `pending`, `failed` or `fulfilled` is returned. A checkout conflict directs the website to observe that attempt. Only a matching Stripe session confirmed expired and unpaid with no pending payment can return `Carvd-Checkout-Action: restart`. Webhooks remain responsible for purchase and license state. First-party checkout accepts the opaque `carvd_referral` HttpOnly cookie through the website’s same-origin API proxy. A retry without an explicit referral token keeps the attribution from the original attempt, even after its cookie expires. Malformed or duplicate ambient cookies are ignored with a fixed warning. Explicit API referral input remains validated. The raw token stays out of payment metadata and browser analytics.

### Affiliate program

An administrator invites a normalized email with the existing audited invitation endpoint. The invited person signs in with Better Auth and verifies the matching address. `GET /v1/affiliate/invitation` returns either a null invitation or its ID, agreement, disclosure, version and one-time claim token. Send the token only in the JSON body of `POST /v1/affiliate/claim` along with `invitationId`, `agreementVersion` and `accept: true`. The API consumes its keyed digest in the transaction that records acceptance. The same flow accepts an offered revision. Accepted terms apply until the member accepts another version.

Send `{ "code": "..." }` to `POST /v1/referrals/exchange` from the configured website origin. A valid code replaces the host-only, HttpOnly, SameSite=Lax referral cookie for the accepted attribution window (30 days by default). Hosted cookies require HTTPS. An invalid click preserves the prior cookie. The response contains only `accepted`. The API limits exchanges to 20 per minute per keyed address scope, retains daily affiliate click totals for 30 days, and stores only keyed referral token digests.

New Checkout intents support Stripe promotion codes. A validated 100% discount can complete a one-time order with a zero total and no PaymentIntent. The mapped item, original price, currency, quantity, full discount and zero tax/total must match. The order issues one license and email with zero commission. [Stripe no-cost Checkout orders](https://docs.stripe.com/payments/checkout/no-cost-orders) On settlement, an eligible click takes precedence. Without one, exactly one applied Stripe coupon uniquely bound to one active member can earn commission. A verified self-referral is queued for administrator review. Refund and dispute corrections follow the authoritative cumulative Stripe state. Currency-specific commissions floor once on net product revenue after discounts and tax exclusion. Refund amounts allocate proportionally between product and tax. The standard rate is 3,000 basis points and earnings mature 30 days after purchase.

Stripe dates a settlement to one second. The worker waits until that second ends. A member must have been eligible throughout the whole second. A click must have been issued by its start and remain unexpired and unrevoked through its end. Coupon bindings and terms must already apply at the start, and changing terms during the second makes the sale ambiguous. The worker applies the recorded eligibility history even after a delayed webhook, code rotation, suspension or reactivation. Existing snapshots survive migration 0013. For pre-migration members, eligibility history begins when 0013 backfills the current state. Review older unsettled referrals manually if their earlier eligibility cannot be established.

The signed event, buyer's purchase/access, license delivery and a financial observation commit together. Affiliate ledger processing runs separately. The protected `GET /v1/cron/affiliate-reconciliation` retries pending observations every five minutes. It handles up to ten intents per run and 25 observations per intent, applying the sale before any early adjustments. Each ledger change and completed observation commit together. The response counts completed observations and failures. Inspect the pending backlog after persistent failures. Admin purchase and ledger views include the sale, attribution terms and evidence. New ledger rows retain source event, provider resource and observed refund identities where applicable. Historical rows without this evidence report null.

A valid click outranks a unique coupon only after the member and agreement qualify for the whole settlement second. Both the token expiry and the agreement’s effective click window must cover it. Self-referral checks compare a purchase-time HMAC and customer ID to the affiliate's verified identity and account links at settlement. A matching identity during that second goes to review. These private fingerprints stay out of member and administrator responses. Existing sale snapshots survive migration. A queued historical sale missing comparable private identity evidence goes to review. Admin attribution `netMinor` and `totalMinor` use ISO ledger units, including the Stripe charge-unit exceptions for ISK, UGX and MGA.

`GET /v1/affiliate/program` and `GET /v1/affiliate/history` return the signed-in member's program and redacted history. Suspended members retain history access. Currency amounts are integer minor units. The API returns a decimal string for a value outside JavaScript's safe integer range. Each balance includes the server’s ISO precision in `minorUnitDigits` for exact presentation. Payout history supplies the external payment date and method label. Internal payment references are visible to administrators.

Administrators list members at `GET /v1/admin/affiliates` and open the ledger and review queue at `GET /v1/admin/affiliates/:id`. Both accept the existing cursor and limit query fields. Detail includes the current suspension state and the commerce customer ID for each purchase awaiting self-referral review. The following confirmed POST commands under that member's path require recent administrator TOTP and an `Idempotency-Key`.

| Path                          | Additional JSON fields                                                                                                                                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `terms`                       | `rateBps` (1–10000), `windowDays` (1–365). The member must accept the offered version.                                                                                                                         |
| `status`                      | `status` is `active` or `suspended`. Suspending revokes existing referral tokens.                                                                                                                              |
| `code`                        | `operation` is `generate` or `revoke`. Both invalidate previous tokens.                                                                                                                                        |
| `coupon`                      | `coupon` is the case-sensitive Stripe coupon ID.                                                                                                                                                               |
| `note`                        | `note` is `disclosure_follow_up`, `agreement_follow_up`, `payout_follow_up`, or `clear`.                                                                                                                       |
| `complimentary-license`       | Uses the linked commerce customer. For an unlinked member, review the customer match and supply `customerId`, or explicitly supply `createCustomer: true` if no match exists. The first grant queues delivery. |
| `review`                      | `purchaseId` and `decision` of `approve` or `decline` for a flagged self-referral. Approval applies current financial state.                                                                                   |
| `approve`                     | `currency` approves matured, unapproved entries in the named currency.                                                                                                                                         |
| `adjust`                      | `currency`, signed integer string `amountMinor`, and a `reason` of `rounding_correction`, `sale_correction`, `payout_correction`, or `contract_correction`.                                                    |
| `payout-reservations`         | `currency` and positive integer string `expectedMinor`. Reserves the exact approved entries and returns the batch ID in `resultId`.                                                                            |
| `payout-reservations/abandon` | `currency` and `batchId`. Releases an unsent batch.                                                                                                                                                            |
| `payout`                      | `batchId`, `currency`, reserved `expectedMinor`, an opaque `batch-...` reference, external date `paidOn` (YYYY-MM-DD), and `method` of `bank_transfer`, `check`, `payment_service`, or `other`.                |

Use upper-case three-letter ledger currencies. A new reservation returns 409 with `affiliate_reconciliation_pending` while a received, unprocessed refund or dispute could affect that member and currency. The redacted HTTP response identifies this condition with `Carvd-Affiliate-Action: reconciliation-pending`. Retry after reconciliation. First reserve the approved amount. Read the batch ID, currency, selected entries and amount in the admin member's `reservedBatches`. Send the external payment for exactly the reserved amount, then record it against that same batch. A refund between reservation and recording becomes a separate balance adjustment. If the transfer was never sent, abandon the reservation. Reconcile an uncertain external transfer with the external system before abandoning or sending money again.

### Administrator identity and recovery

Provision Better Auth on the API with a dedicated `BETTER_AUTH_SECRET` of at least 32 bytes. Keep the singular secret consistent across instances. The application rejects the plural `BETTER_AUTH_SECRETS` override. Use independent secrets for bootstrap, the license/email HMAC, the device HMAC, field encryption and cron. Supply the browser-facing HTTPS website origin as `BETTER_AUTH_URL`, exact additional origins in `BETTER_AUTH_TRUSTED_ORIGINS`, and exact upstream hosts in `AUTH_ALLOWED_HOSTS`. Isolate preview databases, secrets and hosts. In the website project set the build variable `CARVD_API_ORIGIN` to the matching API HTTPS origin. The same-origin `/v1/*` rewrite carries host-only Secure, HttpOnly, SameSite=Lax session cookies. Verify that reset/verification links resolve under that website. Keep passwords, cookies, TOTP seeds, codes and mail links out of request logging.

Create the intended account through sign-up and verify its email through the configured SMTPS service. Compute the lowercase hexadecimal HMAC-SHA256 of its trimmed, lowercased email privately with a separate bootstrap secret of at least 32 bytes. Supply `DATABASE_URL`, `ADMIN_BOOTSTRAP_HMAC_SECRET` and `ADMIN_BOOTSTRAP_EMAIL_HMAC` to the restricted command environment. Run `npm run bootstrap-admin --workspace=@carvd/api`. Expect `promoted` or, for the same completed promotion, `already_bootstrapped`. Any other outcome requires checking the target database, the single verified match and existing admin state. Preserve the singleton bootstrap receipt and remove the bootstrap inputs from runtime scope.

Enroll through a trusted same-origin Better Auth client in the signed-in account. Submit the current password to `POST /v1/auth/two-factor/enable`, import the returned TOTP URI into the personal authenticator, escrow backup codes privately, then send the current code to `POST /v1/auth/two-factor/verify-totp`. Keep both requests and responses out of logs, shell history and support tickets. Verify a sign-out and new password/TOTP sign-in at `/sign-in`. Sensitive commands require a server-recorded TOTP verification within ten minutes. A backup code alone cannot satisfy that proof. The aggregate overview requires an active verified administrator session.

### Operational summary

Open **Administration overview** or read `GET /v1/admin/summary` through the authenticated same-origin API. The response contains lifetime counts and current states from one read-only database snapshot. Counts retain their original number shape when safe and use decimal strings above JavaScript’s safe range. Currency rows contain signed decimal strings in ISO minor units and server-supplied precision. Approved balances include reserved entries until payment is recorded. Reserved amounts describe external obligations. Paid totals use the immutable payout ledger and include historical payouts predating reservation records. Unsupported currency rows are counted separately for investigation.

Missing email/key counts measure the presence of encrypted records. A release also needs the restricted importer’s zero-mismatch report. Pending Stripe intents include abandoned checkouts. Only committed Stripe event receipts appear here. Inspect rejected deliveries and retries in the provider dashboard using restricted access. Reconciliation counts include observations that arrived before the sale. Pending retries and expired delivery leases identify work for the next worker pass. Record aggregate differences across a rehearsal and reconcile against the provider and mail sink before release. [Stripe commerce cutover runbook](../../docs/runbooks/stripe-commerce-cutover.md)

The dashboard’s recent-failure window is the closed interval from the database transaction time minus 24 hours through that transaction time. Delivery uses terminal failed rows’ finish times. Stripe counts committed `checkout.session.async_payment_failed` receipts by processing time. Reconciliation counts observations whose most recent recorded failed attempt fell inside the window, including ones subsequently processed. It measures affected observations, not individual attempts. Ingress rejections remain visible in the provider dashboard.

For payouts, net approved sums signed balances and can include debts. Due is calculated per member and currency as the positive remainder of approved amounts after open reservations, then summed across members. The member count includes each positive remainder once. An open reservation has its own amount, and the existing reservation and reconciliation controls still govern whether a new batch can be created.

### Customer support history

The staff customer view includes refunded amounts and refund status in the original purchase currency. Authorized staff can page through successful certificate issuances at `GET /v1/admin/customers/:id/certificates`. Recording begins at migration 0016. Follow the opaque next cursor for older entries in certificate and audit history.

### Mail confirmation and account recovery

Account email opens the website sign-in page with a one-time fragment. The website clears the fragment from the current history entry and keeps the capability in memory. The mailbox owner selects **Confirm my email** to verify the account, or enters a new password to complete a reset. A link preview leaves the account and capability available to the owner. If an old verification link was retired during migration, signing in with the correct credentials sends a fresh confirmation. Request a new reset if the original reset link expired.

Reset lookup identifiers are hashed and provider verification assertions are encrypted with the auth secret. Migration 0017 retires pending email confirmations issued by older versions. Verification and password reset mail use the serverless invocation lifetime with bounded SMTP connection, greeting and socket timeouts. Registration and recovery acknowledgements return while delivery is pending. Monitor the fixed identity mail failure warning and request a fresh link after delivery failure.

Run `npm run test:restore-auth --workspace=@carvd/api` against a disposable loopback PostgreSQL instance to rehearse the full snapshot, revocation and recovery sequence. Build the API first and provide PostgreSQL client tools and a test role with permission to create databases.

When restoring a database, set `AUTH_RESTORE_LOCK=true` on every API instance before routing any browser traffic to it. Any outstanding database quarantine keeps browser authentication and protected identity access closed for all users. The [browser identity restore gate](../../docs/runbooks/stripe-commerce-cutover.md#gate-browser-identity-after-a-restore) describes the executable quarantine and account reconciliation procedure.
