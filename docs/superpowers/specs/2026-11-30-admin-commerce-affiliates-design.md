# Carvd Admin, Commerce, and Affiliates Design

## Intent

Extend the licensing cutover so Carvd can recover existing license keys, support customers and devices from the existing website, sell perpetual licenses through Stripe Managed Payments, and run a low-volume invite-only affiliate program without a paid affiliate platform.

The work must preserve the licensing branch's security properties: normal validation uses irreversible identifiers, offline certificates remain authoritative for activated installations, and no administrator, browser, payment provider, or referral flow can bypass entitlement checks.

## Goals

- Retain recoverable encrypted copies of imported and newly issued license keys.
- Retain encrypted customer email addresses while preserving deterministic exact lookup.
- Add authenticated administrator and affiliate experiences to the existing React website.
- Give administrators customer, purchase, license, device, recovery, replacement, complimentary-license, affiliate, commission, payout, and audit workflows.
- Replace Lemon Squeezy checkout with Stripe Checkout configured for Stripe Managed Payments.
- Fulfill purchases and reconcile refunds only from authenticated Stripe webhooks.
- Run an invite-only first-party affiliate program with referral attribution and an immutable commission ledger.
- Leave clean extension points for customer self-service, cloud subscriptions, mobile/web identity, and first-party analytics.

## Non-goals

- Automated affiliate money movement, bank-account storage, tax-form storage, or tax advice.
- Replacing PostHog in this phase.
- Building cloud sync, mobile applications, or the customer self-service portal.
- Enabling production Stripe, email, authentication, or affiliate traffic during implementation.
- Removing the Lemon Squeezy bridge before production Stripe reconciliation and cutover.
- Letting the website access the database, encryption keys, Stripe secret, or license signing key directly.

## Constraints

- The administrator and affiliate UI lives in `packages/website`; there is no new frontend package.
- Better Auth runs server-side through the Nest API and owns identity/session tables in the same PostgreSQL service.
- All authorization is enforced by the API. Client-side route guards are presentation only.
- The API and website use explicit allowed origins. Production cookies are secure and scoped for the chosen Carvd domains; previews use isolated configuration.
- Existing license HMACs remain the lookup and validation mechanism.
- Sensitive plaintext must never enter logs, analytics, audit payloads, URLs, command arguments, or tracked fixtures.
- External side effects are idempotent, webhook-driven, and testable using synthetic providers.
- All schema changes are additive.

## Approaches considered

### Hosted identity and affiliate vendors

Clerk plus Dub would minimize implementation, but adds two recurring vendors and affiliate fees that are disproportionate to Carvd's present sales volume. Rejected.

### Fully custom passwords and payments

Hand-writing authentication, session rotation, password recovery, and automated payouts would create unnecessary security and compliance risk. Rejected.

### Selected: Better Auth plus first-party ledger

Use Better Auth for established authentication/session primitives while keeping identity data in Carvd's database. Build referral attribution and commission accounting in Carvd, but keep payouts manual and store only an external payout reference. This matches present scale while preserving a migration path to automation later.

## System boundaries

### Website

The existing Vite/React website adds:

- `/sign-in` for Better Auth.
- `/admin` and nested administrator routes.
- `/affiliate` and nested affiliate routes.
- Referral capture on public landing and pricing routes.
- Stripe Checkout initiation through the API.
- Checkout success and cancellation pages that do not perform fulfillment.

The website stores only a signed, opaque referral token issued by the API. It never stores commission rules or trusts a raw affiliate identifier for checkout.

### API

The Nest API adds modules for:

- Authentication and role authorization.
- Sensitive-field encryption and key rotation.
- Administrator queries and commands.
- Stripe Checkout and webhook reconciliation.
- License issuance and secure delivery.
- Affiliate invitations, referral tokens, attribution, commissions, and payouts.
- Append-only administrator audit events.

### External services

- Stripe hosts Checkout and its customer billing portal. Managed Payments is enabled in the Stripe account, not simulated by application code.
- Stripe webhooks are the authority for successful payment, refund, dispute, and subscription state.
- A transactional email adapter sends license-delivery and recovery mail once configured. Tests use an in-memory adapter; production provider selection/configuration is an operator step.
- Affiliate payouts occur outside Carvd. An administrator records amount, method label, date, and non-sensitive reference after payment.

## Identity and authorization

Better Auth is mounted under the API's `/v1/auth/*` boundary using its PostgreSQL/Drizzle-compatible integration. The website uses the Better Auth React client.

Carvd adds an application profile keyed by Better Auth user ID:

- `customer`: future self-service identity; no privileged access.
- `affiliate`: may view only its own program, referrals, commissions, payouts, and complimentary license.
- `admin`: may access support and commerce administration.

The first administrator is promoted only by an explicit bootstrap command that requires a configured normalized-email HMAC match and refuses to demote or create users. Runtime authorization never grants admin from an environment email allowlist.

Bootstrap requires one Better Auth user with a verified email, a dedicated bootstrap-email HMAC secret, and an exact expected HMAC supplied through protected configuration. The one-time idempotent command refuses zero or multiple matches and never reuses the license-key pepper.

Administrator sessions require verified TOTP before sensitive commands. Key reveal, replacement, activation-limit changes, device deactivation, complimentary issuance, affiliate status/rate changes, commission approval/reversal, and payout recording require a server-validated authentication event within the previous 10 minutes; client timestamps never satisfy this. Better Auth handles credentials, recovery, session rotation, CSRF protections, and two-factor state.

Affiliate invitations carry a one-time HMAC-stored claim token. Acceptance binds the authenticated Better Auth user to exactly one affiliate record and requires acceptance of the current versioned program agreement. `customer_accounts` explicitly link Better Auth users to commerce customers. A uniquely matching verified email HMAC may be proposed for automatic linkage; zero or multiple matches require administrator review, and customers are never merged merely because emails match. An affiliate's complimentary license uses an explicit linked commerce customer.

## Sensitive data

### Encryption envelope

Recoverable secrets use AES-256-GCM with:

- A random 96-bit nonce per value.
- Authenticated context binding the ciphertext to entity type, entity ID, field, and key version.
- A versioned 256-bit encryption key supplied through protected server configuration.
- Ciphertext, nonce, authentication tag, and key version stored separately from business fields.

Configuration accepts an active encryption-key version plus a key ring so old values remain decryptable during rotation. Startup rejects duplicate, malformed, missing-active, or undersized keys. Decryption fails closed on context mismatch or authentication failure.

### License keys

`license_secrets` stores one current encrypted key per license. The existing `licenses.key_hmac` and suffix remain the only normal validation/search fields. Import and issuance calculate HMAC and encryption in the same transaction.

Administrator reveal returns a key once with `Cache-Control: no-store`; the website keeps it only in component memory, clears it on navigation/timeout, and never places it in URL, storage, analytics, or error reporting.

### Customer email

Customers retain the existing normalized email HMAC for exact search and gain encrypted original email storage. Display/recovery decrypts only for authorized workflows. Search input is normalized and HMACed server-side.

## Administrator console

The `/admin` experience includes:

- Summary: customers, purchases, active/revoked licenses, active devices, migration status, recent commerce failures, pending commissions, and due payouts.
- Customer search: exact email, provider order ID, license suffix plus a disambiguating field, or internal ID.
- Customer detail: encrypted email reveal, purchases, entitlements, licenses, devices, refunds, affiliate attribution, and audit activity.
- License actions: reveal, resend, replace, change activation limit, revoke, issue complimentary license, and inspect certificate/activation history without exposing device hashes.
- Device actions: show user-facing name and timestamps; deactivate one active device.
- Affiliate management: invite, activate/suspend, set rate and attribution window, generate/revoke codes, issue complimentary license, and maintain private notes.
- Commission management: inspect immutable ledger entries, approve matured commissions, and create correcting entries rather than editing history.
- Payout management: group approved balances, record an external payout, and associate ledger entries atomically.
- Audit: actor, action, target type/ID, request ID, timestamp, and redacted structured metadata.

Destructive or financially meaningful actions require an explicit confirmation dialog and server-side idempotency key.

Every administrator mutation and its audit row commit in the same database transaction. Key reveal writes an allowlisted audit row before decryption and returns nothing if the audit write fails. Audit metadata never copies arbitrary request bodies.

## License recovery and issuance

### Imported keys

The Lemon Squeezy manifest continues to carry plaintext only through the restricted operator pipeline. Apply stores the encrypted key alongside the existing HMAC. Dry-run never encrypts or persists it. Replays verify that an existing encrypted value decrypts to a key with the expected HMAC without revealing it.

Existing production data imported before this migration must be re-imported from the archived manifest or re-exported while Lemon Squeezy remains available; the migration reports missing encrypted recovery records as a release blocker.

### New and replacement keys

Carvd generates cryptographically random, human-readable, case-insensitive keys with a versioned prefix and checksum. Only the HMAC, suffix, and encrypted copy persist. Generation retries on the database uniqueness constraint.

Replacement is transactional: create the successor license, transfer the entitlement and allowed configuration, mark the predecessor replaced/revoked, retain history, and audit the relationship. Existing offline certificates cannot be remotely erased; the console communicates that limitation.

Delivery sends the key through the configured email adapter and records only delivery provider ID/status, never message body or key. Failed delivery does not roll back a successfully fulfilled purchase; administrators can resend.

Email delivery uses a transactional outbox. A protected Vercel Cron endpoint atomically claims bounded batches with retry/backoff; administrator resend adds a new outbox attempt. Checkout/webhook acknowledgment never waits for email delivery.

## Stripe commerce

### Checkout

The API creates Checkout Sessions from server-owned product/price mappings. The browser supplies only the requested Carvd offering and an opaque referral token. The API sets a stable idempotency key, validates the referral, and attaches non-secret internal purchase intent and affiliate attribution IDs as Stripe metadata.

The initial checkout accepts exactly one server-mapped perpetual desktop line item. Schema/contracts also support a future cloud subscription without granting it until a mapped paid subscription exists.

### Webhooks

The Stripe webhook controller verifies the exact raw body with the endpoint secret before parsing. Supported events include successful/failed asynchronous Checkout payment, refunds, disputes, and subscription lifecycle events required by the mapped offerings.

Fulfillment is atomic and idempotent:

- Persist the Stripe event marker.
- Resolve a pending purchase intent and authoritative Stripe objects.
- Upsert customer and purchase.
- Grant the mapped entitlement.
- Generate/encrypt a license for a perpetual purchase exactly once.
- Create affiliate attribution and pending commission entries when eligible.
- Queue delivery through an outbox record.

Refunds create explicit purchase, entitlement, license, and commission-reversal transitions. Partial refunds reduce commission basis proportionally without revoking perpetual access unless the business rule explicitly identifies a full product refund. Disputes suspend access under a documented reversible state; winning a dispute restores only through an authoritative Stripe transition.

The existing Lemon Squeezy provider remains supported during cutover. Provider-specific IDs are unique within provider, and a customer may own purchases from both providers.

## Affiliate program

### Program defaults

- Invite-only.
- 30% commission on net product revenue after discounts and refunds, excluding tax.
- 30-day last-eligible-click attribution.
- 30-day commission hold.
- Manual monthly payouts.
- Full refunds reverse commission; partial refunds add proportional negative adjustments.
- Self-referrals are flagged and ineligible pending administrator review.

Every affiliate stores versioned terms. Each attributed purchase snapshots the effective rate, currency, basis rule, attribution window, and terms version so later changes do not rewrite history.

### Referral attribution

An active affiliate code is exchanged by the API for a cryptographically random opaque referral token. Only its HMAC is stored with affiliate, issue/expiry, revocation, and attribution state. The cookie is Secure, HttpOnly, SameSite=Lax in production and contains no claims or commission data. Issuance is rate-limited and records bounded daily click aggregates rather than IP addresses or user-agent history.

Checkout resolves the token again under transaction. Direct coupon attribution is supported only where the coupon is uniquely bound to one active affiliate. The final purchase records the attribution evidence type without retaining browsing history.

### Commission ledger

Commission entries are immutable signed amounts in the purchase currency:

- `earned`: positive pending amount from a settled eligible sale.
- `refund_adjustment`: negative amount tied to a refund.
- `manual_adjustment`: positive or negative administrator correction with reason.
- `payout`: negative approved balance associated with a payout record.

Amounts use integer minor units. The sum of ledger entries is the balance; statuses control maturity and approval but never mutate amount. Duplicate provider events cannot duplicate entries. Cross-currency balances are never combined.

The authoritative commission basis is Stripe's settled line-item subtotal after discounts, excluding tax and less authoritative refunded amounts. Currency exponent comes from a server-owned ISO currency table. Commission is floored once per purchase in integer minor units. Cumulative negative refund adjustments cannot exceed the original earned amount. Payouts allocate approved entries in one currency only and never combine currencies.

### Affiliate portal

The `/affiliate` experience shows program terms, referral URL/code, attributed sales with customer identity redacted, pending/approved/paid totals by currency, payout history, and the complimentary license. It does not reveal customer emails, license keys belonging to customers, payment identifiers, or fraud signals.

Affiliate suspension blocks new token issuance and portal mutations but preserves historical balances. Complimentary licenses are independent and require an explicit separate revoke action. Program agreement and disclosure copy is versioned content; acceptance version, commission terms version, rate, and window are snapshotted on attributed purchases.

### Payouts and tax information

Carvd stores no bank account, payment credential, government identifier, or tax form. Administrators pay externally and record a non-sensitive reference. The runbook requires confirming contracts, disclosures, tax collection/reporting, and payout procedures with qualified accounting/legal advisers before the first payout.

## Analytics boundary

Operational reporting uses the commerce/licensing database. Product-usage analytics remains in PostHog for this phase. New Carvd audit, commerce, referral, and support events must not be mirrored to PostHog with customer PII or secrets.

PostHog and all other public-site analytics mount only inside public routes. They are not initialized on `/admin`, `/affiliate`, or `/sign-in`; protected DOM, key reveals, support searches, and affiliate financial views are never observable by autocapture, session recording, or pageview code.

The future first-party analytics system will ingest pseudonymous events into a separate event store and expose aggregates through the same admin shell. Transactional API tables are not used as an unbounded clickstream.

## Failure handling

- Missing encryption keys make affected recovery operations unavailable but do not invalidate HMAC validation or existing certificates.
- Authentication-provider/database outages fail protected routes closed and do not affect offline desktop use.
- Stripe API failure prevents Checkout creation; webhook failures return retryable responses without partial fulfillment.
- Email failure leaves an auditable pending/failed outbox item and a recoverable key.
- Referral failure never blocks an otherwise valid purchase; it creates no commission and records a redacted operational warning.
- Affiliate suspension stops new attribution but preserves historical balances and licenses unless separately revoked.
- Payout recording is atomic with its ledger allocations and idempotency key.
- Self-referral compares the affiliate's verified normalized-email HMAC/customer link with the purchaser, flags the attribution for review, and creates no automatic commission without exposing either email.

## Testing

- Unit tests for encryption context, rotation, malformed keys, generator/checksum, authorization, commission arithmetic, attribution expiry, and redaction.
- PostgreSQL integration tests for import/replay, exact search, atomic replacement, fulfillment idempotency, refund/dispute transitions, affiliate terms snapshots, ledger invariants, concurrent webhooks, and payout allocation.
- API tests for Better Auth session/role enforcement, recent-auth requirements, raw Stripe signatures, body limits, CORS/CSRF, no-store responses, and stable redacted errors.
- Website tests for protected routing, semantic admin workflows, key clearing, confirmation dialogs, referral capture, Checkout initiation, affiliate privacy, and accessibility.
- End-to-end tests with synthetic Stripe/email providers and disposable PostgreSQL. No live external mutations occur in CI.

## Delivery stages

1. Encryption, schema, importer backfill, issuance, and audit primitives.
2. Better Auth, roles, and protected administrator API.
3. Existing-website admin and affiliate shells.
4. Customer/license/device support workflows.
5. Stripe Checkout, webhook fulfillment, delivery outbox, and website purchase flow.
6. Affiliate attribution, ledger, portal, and manual payout workflow.
7. Full migration rehearsal, operational documentation, independent security/whole-branch review.

Production provisioning, key material, Stripe Managed Payments enrollment, DNS/cookie configuration, mail provider credentials, real customer import, and the first affiliate payout remain explicit operator actions after reviewed code is complete.

The API uses exact per-route raw-body matching for Stripe and Lemon Squeezy. Better Auth keeps its required parser/content types and separate conservative limits. Credentialed CORS accepts only explicit website/admin origins; production cookie domain and preview origins are isolated. Shared/database-backed rate limits protect sign-in, referral exchange, Checkout creation, key reveal/resend, and administrator mutations. Admin responses use a restrictive CSP and referrer policy.

Migration reports include customers missing encrypted email and licenses missing encrypted recovery keys. Ciphertext/HMAC mismatches fail apply and replay. Production release requires zero missing or mismatched recovery records. Replacement/revocation UI states plainly that already-issued perpetual offline certificates cannot be remotely erased.
