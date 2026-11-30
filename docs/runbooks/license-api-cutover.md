# License API cutover and recovery

## Scope and current state

Tasks 1–7 implement and locally qualify the Nest API, schema, import/reconciliation, temporary Lemon Squeezy bridge, and offline desktop certificates. **Everything in the provisioning and cutover sections below is a Task 8 operator action, not an already completed deployment.** No production keys, Vercel/Neon resources, DNS, webhook subscriptions, environment changes, release, or production import have been performed by Task 7. Record owner, approved commit, environment, timestamps, reconciliation reports, and rollback decision in the change ticket; never record secret values.

Follow [AGENTS.md](../../AGENTS.md) for workflow and release gates. Use reviewed PRs to `develop`, then the established release process to `main`. The [API README](../../packages/api/README.md) lists every runtime variable and local command. This runbook does not authorize a release by itself.

## Website support console

Open **Administration → Customers** to find a customer by exact email, internal customer ID, or provider and order ID. Add a four-character license suffix to narrow a search. The customer record has separate pages for purchases, entitlements, licenses, devices, and audit activity. **Licenses** and **Audit** also provide workspace-wide lists.

Confirm the customer or license ID before issuing a complimentary license, resending delivery, changing a limit, replacing or revoking a license, or deactivating a device. Replacement and revocation preserve already-issued perpetual offline certificates. Private email and key reveals close after 30 seconds. If recent verification is required, sign out and sign in with the authenticator. If sign-out fails, use **Check session** to verify access again. After an uncertain network outcome, retry in the same confirmation dialog to reuse the command receipt. Check audit activity before starting a new command. A successful resend queues a delivery. Resend can queue a recoverable license while SMTP is unavailable. Restore the mail configuration and run the delivery worker before treating the message as sent.

See the [Stripe commerce cutover and restore gates](stripe-commerce-cutover.md) for the independent checkout switch, operator sign-off and rollback.

## Stripe API rehearsal

Apply migrations through 0014 and configure the isolated Stripe test account using the server-owned product, one-time price, expected base currency and unit amount, site origin and protected credentials in the [API configuration reference](../../packages/api/README.md#stripe-checkout). Enable Managed Payments for the eligible test product. Preserve the Lemon Squeezy endpoint and existing checkout during the API rehearsal.

Register the exact HTTPS `/v1/webhooks/stripe` path for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`, `charge.refund.updated`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_reinstated`, and `charge.dispute.funds_withdrawn`. Each deployment needs its own endpoint signing secret. Preserve the unmodified UTF-8 JSON bytes and the `Stripe-Signature` header. The Stripe route admits 1 MiB for dispute evidence. Lemon Squeezy retains its 16 KiB limit. Redelivery after a transient provider or database failure is safe. Reconcile duplicate deliveries, delayed payments, partial/full refunds, failed or canceled refunds, and late dispute wins against the protected purchase and license views. Before enabling website Stripe sales, rehearse a paid, delayed and canceled checkout in an isolated environment. Configure a dedicated API `CRON_SECRET`, `AUTH_SMTP_URL` and `AUTH_EMAIL_FROM`; verify authenticated cron reaches the delivery queue and a test message reaches the controlled mailbox. Configure the website’s `CARVD_API_ORIGIN` and rebuild with `VITE_CHECKOUT_PROVIDER=stripe`. To return new buyers to Lemon Squeezy, rebuild with `VITE_CHECKOUT_PROVIDER=lemon` and the existing Lemon checkout URL. Continue processing Stripe webhooks and deliveries for all already-open sessions. See the [delivery operations reference](../../packages/api/README.md#license-delivery).

## Task 8: provision and establish trust

1. Confirm the intended Vercel team and independent API project. Set project Root Directory to `packages/api`, retain zero-config NestJS detection/default Node runtime, and verify deployment output contains exactly **one** Function. Do not add per-route entrypoints or custom rewrites. Keep the website project separate. Select a reviewed exact Vercel CLI version and use its supported commands.
2. Install/attach Neon through Vercel Marketplace for that project; select a nearby region. Create separate preview and production database branches and credentials. Enable available backup/PITR retention and record the restore window. Preview never receives production secrets/customer data unless a separately approved migration rehearsal explicitly requires it; prefer provider test-mode fixtures.
3. In server environments configure `DATABASE_URL`, `LICENSE_KEY_HMAC_PEPPER`, `DEVICE_ID_HMAC_PEPPER`, `LICENSE_SIGNING_KEY_ID`, `LICENSE_SIGNING_PRIVATE_KEY`, `LEMONSQUEEZY_WEBHOOK_SECRET`, `LEMON_SQUEEZY_API_KEY`, `LEMON_SQUEEZY_PRODUCT_MAPPINGS`, `LEGACY_TEST_MODE`, and `CARVD_DEPLOYMENT_ENV`. Set `CARVD_DEPLOYMENT_ENV=preview` with `LEGACY_TEST_MODE=true` for isolated provider test-mode preview, and `CARVD_DEPLOYMENT_ENV=production` with `LEGACY_TEST_MODE=false` for production. The explicit deployment setting must match Vercel's `VERCEL_ENV` when present; validated `VERCEL_ENV` can be used as fallback if the explicit setting is absent. Do not infer commerce mode from `NODE_ENV`: hosted preview may also use `NODE_ENV=production`. Missing/invalid/conflicting deployment settings make supported webhooks unavailable. Verify names/scopes without showing values. Secrets are lazy: green health alone does not prove them valid. Store the two independent high-entropy peppers in the secret manager and backup escrow. Changing either breaks existing lookups/bindings; do not rotate them as signing keys.
4. Generate **new environment-specific** Ed25519 material on the approved operator host, outside the repository, with shell history/tracing and terminal recording disabled. The following commands create secrets in an operator-controlled temporary directory; run only during Task 8:

   ```sh
   umask 077
   CARVD_KEY_DIR=$(mktemp -d)
   openssl genpkey -algorithm ED25519 -out "$CARVD_KEY_DIR/signing-private.pem"
   openssl pkey -in "$CARVD_KEY_DIR/signing-private.pem" -pubout -out "$CARVD_KEY_DIR/signing-public.pem"
   openssl pkey -pubin -in "$CARVD_KEY_DIR/signing-public.pem" -noout
   openssl pkey -pubin -in "$CARVD_KEY_DIR/signing-public.pem" -outform DER | openssl dgst -sha256
   ```

   Import the private PEM with literal newlines into `LICENSE_SIGNING_PRIVATE_KEY` using the secret manager/hosting protected input; set a new stable `LICENSE_SIGNING_KEY_ID`. Do not paste it into chat, pass it as a CLI value, or commit it. Escrow encrypted private material and peppers separately from database backups, then securely dispose of the exact temporary directory according to the operator host's storage policy. Commit **only** the SPKI public PEM under its matching `kid` in `packages/desktop/src/main/license-public-keys.ts` via reviewed PR. Verify algorithm is Ed25519 and fingerprint matches the secret manager's public key. Keep previous public keys indefinitely while their perpetual certificates remain valid. Rotation adds the new public key to a desktop release before switching the API's active signing key. An empty trust set or mismatched `kid` is a release blocker.

5. Configure `api.carvdstudio.com` on the API project and apply the exact DNS record supplied by Vercel at the DNS provider. Verify DNS ownership and valid HTTPS with no redirects. The packaged desktop uses `https://api.carvdstudio.com/v1` regardless of preview override. No HTTP or certificate-verification exception is permitted.
6. From the linked `packages/api` directory, verify context with `vercel project inspect --non-interactive`. Check team, project and environment before every mutation. Stage a production build with `vercel deploy --prod --skip-domain`; inspect the returned URL with `vercel inspect`. A preview promotion rebuilds with production configuration, so smoke the staged **production** deployment, then use `vercel promote "$CARVD_STAGED_DEPLOYMENT_URL"` only after the gates below. Use `vercel curl` for protected preview access; do not disable deployment protection. `CARVD_STAGED_DEPLOYMENT_URL` is an operator variable containing the inspected deployment URL.

## Task 8: export, preview rehearsal, and production reconciliation

Use an access-restricted operator shell with `set +x`, restrictive umask, and no recording. Set variables through the secret manager, never literal credentials in command history. Use provider read-only credentials with the smallest account scope available. Preserve exact key case; only surrounding ASCII whitespace is trimmed. Set `CARVD_MANIFEST_PATH` to an untracked encrypted-at-rest archive path. Real manifests contain plaintext keys and emails; no stdout display, CI artifacts, screenshots, or telemetry capture is allowed.

```sh
umask 077
set -o pipefail
npm --silent run legacy:export --workspace=@carvd/api > "$CARVD_MANIFEST_PATH"
npm --silent run legacy:import --workspace=@carvd/api -- --dry-run < "$CARVD_MANIFEST_PATH"
```

The direct streaming diagnostic form is `npm --silent run legacy:export --workspace=@carvd/api | npm --silent run legacy:import --workspace=@carvd/api -- --dry-run`; both `--silent` flags and pipeline failure detection are required. For the actual cutover, archive one export and import that same reviewed snapshot rather than refetching between dry-run and apply. Encrypted archival source data is retained until reconciliation and restore have been verified.

1. Rehearse on preview with provider **test-mode** source data, `CARVD_DEPLOYMENT_ENV=preview`, and `LEGACY_TEST_MODE=true`; normal `NODE_ENV=production` runtime optimization is supported. Verify test deliveries succeed, live deliveries are rejected, and the production deployment boundary rejects test mode regardless of Node runtime mode. Load `DATABASE_URL` through protected environment input, then apply committed migrations with `npm run db:migrate --workspace=@carvd/api -- --database-env DATABASE_URL` from the root. Never pass the credential itself in arguments or npm banners. Unset `TEST_DATABASE_URL` before reviewed remote migrations. Never run destructive integration tests on preview/production Neon.
2. Run dry-run, require `ok=true` and zero conflicts, then apply and replay the same snapshot:

   ```sh
   npm --silent run legacy:import --workspace=@carvd/api -- --apply < "$CARVD_MANIFEST_PATH"
   npm --silent run legacy:import --workspace=@carvd/api -- --apply < "$CARVD_MANIFEST_PATH"
   ```

3. Require exact equality between reviewed source counts and destination counts for customers, purchases, entitlements, licenses, and imported instances on a fresh database; zero missing associations, collisions, unexpected product/variant mappings, or mixed modes. Replay must produce zero duplicate rows and zero new licenses/purchases/grants. Compare provider identifiers through an access-controlled reconciliation tool, not plaintext keys. Reports intentionally omit raw HMAC samples; representative activation validates actual lookups. Case-distinct keys must remain distinct.
4. Before production import, back up production as below, select production credentials/mode/mappings explicitly, apply additive migrations, dry-run/apply/replay the archived production snapshot, and repeat the same zero-tolerance reconciliation. Pause release on every unresolved discrepancy. Store redacted reports only.
5. Dry-run validates activation limits as integers in `1..2147483647`; insertion counts use destination `(license_id, legacy_instance_id)` identity even for late-arriving migrated instances. Independently reconcile source IDs and aggregate destination counts. The source adapter retries only explicit transient network causes/timeouts/statuses; redirects and permanent fetch errors fail immediately. Diagnose allowlisted source URLs instead of permitting redirects.
6. Exporter v1 represents one mapped product/variant per order and rejects unsupported future-expiring licenses or conflicting associations. Documented `partial_refund` order history preserves perpetual access; full refunds remain terminal independently of license timestamps. Complete exports carry explicit `instanceSnapshot` scope and observation time, separate from license versions. Missing provider-owned instances in that scope are deactivated; Carvd-owned and migrated activation history remains intact. Partial webhooks and old manifests without this metadata never infer deletion. Equal/older complete scopes cannot overwrite newer instance state. Archive and import the same snapshot; do not edit its scope or timestamps to force a replay. See the [manifest contract](../../packages/api/scripts/README.md).

## Task 8: bridge and representative-key smoke

1. Keep existing Lemon Squeezy checkout and provider key delivery active. Configure the website's `LICENSE_API_WEBHOOK_URL` to the API's HTTPS `/v1/webhooks/lemonsqueezy` endpoint without credentials/query/fragment. Website `LEMON_SQUEEZY_WEBHOOK_SECRET` and API `LEMONSQUEEZY_WEBHOOK_SECRET` must hold the **same** provider signing secret. API also needs Admin credentials, mode and mappings. Do not forward the secret itself.
2. In the provider dashboard, enable `license_key_created`, `license_key_updated`, and `order_refunded` on the existing signed website webhook subscription (preserve `order_created` for existing purchase analytics). The website forwards original bytes/signature to the API and fails non-successfully for retry on bridge errors. Alternatively, a deliberately reviewed direct API subscription for those three types must use its own correctly configured signature secret and avoid double delivery assumptions. Keep one documented route.
3. Use provider test-mode purchases/events in preview to verify each supported event, a repeated delivery, full refund, and partial refund. Verify current hydration plus atomic per-license versions prevent stale active events from restoring disabled licenses. Rehearse a paid license request paused after hydration while a full refund commits; when it resumes the purchase must remain refunded, grants/licenses revoked, and fresh activation denied. Verify unchanged license A does not suppress new or newly disabled sibling B on the same order. Partial refunds preserve perpetual purchase access. Count rows before/after duplicates, expect no duplicate grants/keys. Unknown authenticated events have no licensing side effects. Check 16 KiB payload limit against provider delivery samples; do not log or retain raw bodies.
4. After import and before releasing desktop, verify a new provider purchase after the snapshot is bridge-synchronized. Re-export/reconcile any import-to-bridge gap; subscription retries do not guarantee capture of events from before subscription. Do not replay an old unversioned manifest over live events as an access-reset mechanism.
5. Smoke representative authorized keys in an isolated desktop profile with analytics consent denied and request-body/error tracing disabled: active imported key with legacy instance, case-distinct key, at-limit key, disabled/revoked key, and post-import purchase. Obtain keys through the operator secret workflow, never arguments or telemetry. Use an unpackaged preview build with the matching **preview** public key and `MAIN_VITE_LICENSE_API_URL`; no test flag/fixture key in a releasable artifact. For production candidate use the ordinary trust set and stable origin.
6. For an active key, verify activate → validate → deactivate → reactivate, local signature/installation binding, then quit and relaunch with licensing connectivity blocked and confirm paid actions remain available. Confirm the offline relaunch sends no license validation request. Copy only its certificate into a profile with a different installation UUID and verify rejection; alter the signed payload and verify rejection. A full-profile clone including identity is outside the software binding guarantee. Remove smoke activation slots using normal deactivation while online.
7. For a pre-upgrade paid-cache profile, simulate an unavailable API before first migration: paid access survives with `license_migration_pending`, no new key activates. Restore connectivity and migrate; legacy instance/cache fallback disappears. An authoritative invalid/revoked response removes fallback persistently. A malformed response is unavailable, not authoritative. Preserve encrypted test profiles only as explicitly approved; never publish traces containing keys/certificates.

## Task 8: backup, immediate cutover, and monitoring

Before promotion/release, verify a recoverable backup and a restore on a separate restricted branch/database. Set `CARVD_BACKUP_PATH` through the operator environment; it is a shell variable, not application configuration. Configure libpq's `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE` (plain database name, **not** a connection URI), `PGSSLMODE`, and `PGPASSFILE` through the operator secret workflow for the source database. Protect the password file with owner-only permissions. This keeps database credentials out of command arguments:

```sh
umask 077
pg_dump --format=custom --no-owner --file="$CARVD_BACKUP_PATH"
pg_restore --list "$CARVD_BACKUP_PATH" > "$CARVD_BACKUP_PATH.inventory"
```

Now replace **all** libpq target variables through the secret workflow with the separate restore branch's settings. Independently inspect the host/branch in Neon, require an empty database with no application traffic, then confirm the selected database and restore:

```sh
psql -X --no-psqlrc -v ON_ERROR_STOP=1 -c 'SELECT current_database();'
pg_restore --exit-on-error --no-owner --dbname="$PGDATABASE" "$CARVD_BACKUP_PATH"
```

Encrypt/archive dump and inventory under the approved backup policy, remove cleartext copies, compare table counts/constraints, and activate an authorized smoke key on the restored branch with the same peppers and isolated signing configuration. Backups contain sensitive hashes/device names/source audit IDs even without plaintext keys. Test restored import/webhook replay and verify no duplicates. Record backup time and measured recovery time. A provider-export replay alone cannot restore Carvd activations, migration allowance history, peppers, or issued trust; keep database and secret escrow.

Complete the API/website/desktop scoped gates, full Electron suite, production build and production test-control inventory gate. Verify API production build/one Function, healthy HTTPS, reconciled import, bridge catch-up, matching public trust, representative smoke, and restore evidence. Promote the already smoked staged production deployment, verify stable origin, then release the signed desktop update immediately through the established release workflow. The desktop migration makes Carvd authoritative for activate/validate/deactivate immediately. Do not keep a prolonged dual-runtime mode. Keep checkout/key delivery on Lemon Squeezy until the separately designed commerce replacement is ready.

For the first hour check every five minutes, then hourly for 24 hours. Configure hosting alerts before cutover: any sustained licensing 5xx (more than 1% over five minutes or three consecutive failed synthetic health/activation checks), any unreconciled import conflict, bridge non-2xx/retry backlog beyond five minutes, unexpected certificate verification failures, and activation-limit spikes above the rehearsed baseline. At low volume inspect absolute failures as well as percentages. Stop release/promotion immediately for a reproducible loss of existing paid access, trust mismatch, or unexplained count mismatch. Health does not query the database. Existing code supplies request IDs/redacted error envelopes, not a completed metrics/alerts deployment: Task 8 must configure route/status/latency metrics in hosting, redacted desktop support diagnostics and bridge retry alerts without body logging. No license keys in metric labels.

Read-only database checks (execute through an operator connection, capture aggregate output only):

```sql
SELECT status, count(*) FROM licenses GROUP BY status;
SELECT status, count(*) FROM purchases GROUP BY status;
SELECT status, count(*) FROM entitlements WHERE code = 'desktop_v1' GROUP BY status;
SELECT count(*) AS migration_replacements FROM licenses WHERE migration_replacement_used_at IS NOT NULL;
SELECT event_type, count(*), max(processed_at) FROM provider_events
  WHERE received_at > now() - interval '1 hour' GROUP BY event_type;
SELECT count(*) AS unprocessed_markers FROM provider_events WHERE processed_at IS NULL;
SELECT count(*) AS at_or_above_limit FROM (
  SELECT l.id FROM licenses l JOIN activations a ON a.license_id = l.id
  WHERE a.deactivated_at IS NULL GROUP BY l.id, l.activation_limit
  HAVING count(*) >= l.activation_limit
) occupied;
```

These tables do **not** contain failed HTTP attempts or rolled-back webhook markers; zero unprocessed markers is not proof of delivery. Correlate hosting request IDs/status/latency, provider delivery/retry dashboard, and support reports. `at_or_above_limit` includes imported-instance replacement semantics and is a trend, not proof of abuse.

## Emergency rollback and recovery

Rollback to Lemon Squeezy is available **only while its licensing API and account are still operational**. Confirm this with an authorized smoke first; do not assume the published shutdown date guarantees availability. A new desktop's Carvd DTO/certificate contract is incompatible with Lemon Squeezy's endpoint. DNS changes or pointing the new client directly at Lemon Squeezy are not rollback. There is no legacy runtime switch or compatibility proxy in this implementation.

For an API regression, promote a known compatible prior **Carvd** deployment with `vercel rollback "$CARVD_KNOWN_GOOD_DEPLOYMENT_URL"` in the verified API project; retain additive schema and the same peppers/key IDs. Inspect the resulting production target and smoke the stable origin. Vercel rollback disables automatic production domain assignment until a later promotion. Do not restore an old database over live writes to fix code.

If a legacy-provider fallback is necessary and Lemon Squeezy works, halt the new desktop rollout and use the separately reviewed emergency desktop release/compatibility plan to route **new activations** through the previous provider contract. That plan is a Task 8 prerequisite if this rollback route is required; the old binary alone cannot validate Carvd certificates. Preserve already issued Carvd certificates/profiles and their public trust. Never force already activated customers to downgrade or erase certificates. If no tested compatible emergency release exists, use forward recovery of Carvd instead of claiming a DNS rollback is possible. After provider shutdown this route is unavailable: recover Carvd from backups and source archives.

For recovery: isolate failed writes/bridge deliveries, preserve encrypted current backup and deployment identifiers, restore to a separate Neon branch, apply committed additive migrations as needed, restore the **same** peppers and trusted signing key, compare counts/constraints and activation allowance history, run isolated smoke, then deliberately switch the API's database target and redeploy/promote the reviewed build. Replay the archived normalized manifest with dry-run/apply, respecting source-version guards, and replay original signed provider deliveries via the provider dashboard. Keep original bytes/signature intact; do not synthesize signatures in production or delete deduplication markers. Unknown refund purchases return retryable 503 until their purchase is reconciled; hydrate/import missing associations, then replay. Duplicate events/imports are idempotent. Reconcile the entire restore gap against provider records; provider history cannot recover post-snapshot Carvd-only activations, so restore/PITR must cover them or require an audited repair.

Manual entitlement/license repairs require a separate reviewed transaction, internal record IDs, a before/after backup, and a redacted audit ticket. There is no shipped public admin repair endpoint/CLI. Do not improvise broad SQL updates or clear one-time migration markers. A stolen signing key requires a new key and desktop trust/release response; permanently offline perpetual certificates cannot be remotely revoked. Restore ordinary operation only after representative keys, bridge catch-up, offline relaunch, and count reconciliation pass again.

### Website workspace routing

Set the website build variable `CARVD_API_ORIGIN` to the HTTPS origin of the matching API deployment, with no trailing slash. Each preview needs its own isolated API. The website rewrites `/v1/*` to that origin. With no origin configured, protected API requests return a failure. Configure `BETTER_AUTH_URL` on the API as the browser-facing website origin, trust the exact website origin, and allow the API's upstream HTTP host. Verify a host-only session cookie, a reset link returning to the same website's `/sign-in`, and a fresh analytics-free document across public/private navigation before cutover. Keep request query strings and authentication mail links out of logs.

For local development, run the API on port 3001 and the website on port 3000. Use the website origin for Better Auth and allow the local proxy target host on the API.

### Affiliate program and manual payouts

Apply migrations through 0014 before enabling referrals. Migration 0014 uses PostgreSQL pgcrypto in the public schema and generates a private database key to seal historical affiliate address digests. Include the entire private schema in restricted backups. If the API and migration use different database roles, grant the API role EXECUTE on `public.affiliate_seal_identity_digest(text)` and `public.affiliate_open_identity_digest(text)`. Keep the key table private. Keep the license HMAC pepper stable across API instances. Invite a synthetic member on a preview, accept its agreement, exchange its code through the website proxy, complete one test-mode purchase, and reconcile its earned commission and refund against the Stripe settlement. Confirm that suspension invalidates existing referral tokens, preserves historical balances, and leaves a complimentary license active. The API README lists the command fields and the reviewed note and adjustment categories.

In the website, open **Administration → Affiliates** to create an invitation. Give the recipient the ordinary website sign-in address through the approved channel. A new recipient can choose **Create an account**, verify the matching email address, and sign in to review the versioned agreement and disclosure. Existing members see proposed revisions under **Program**. The affiliate's shared pricing link uses a public code in the fragment. The landing and pricing routes exchange that code for the API's HttpOnly cookie and remove it from the address. A failed exchange still opens the page for purchase.

On a member record, check the customer directory before linking a customer or confirming the creation of one for a complimentary grant. Use **Commissions** to select one member, inspect the purchase evidence for a flagged referral, approve matured entries by currency, or append a correction with a controlled reason. On a network interruption, retry inside the open confirmation dialog to reuse its idempotency key.

Before the first external payout, obtain qualified legal and accounting review of the affiliate agreement, disclosure wording, contracts, tax collection/reporting, and the manual payment procedure. Keep bank credentials and tax forms in the approved external system. Carvd stores currency, amount, method label, payment date, and an opaque batch reference. Use one reference and one idempotency key per affiliate and currency for the recorded payment.

Each month, approve matured entries and reserve the payout in its original currency. Verify the reserved amount, selected entries, currency, member and batch ID before sending any money. Select **Record external payout** after the transfer and enter the actual date, method and non-sensitive reference. Record the actual external transfer against that batch even if a refund arrived after reservation. A later debit carries forward. Abandon a reservation only after confirming no external payment was sent. When a new reservation returns `affiliate_reconciliation_pending`, wait for the affiliate reconciliation worker and refresh the balance. For other reservation conflicts, reconcile the batch and external reference before making another transfer. Keep immutable adjustment, approval, review, and allocation records in database backups. A restored database must be reconciled against external payouts and signed Stripe events before processing resumes.

Monitor the affiliate reconciliation cron separately from license delivery. The five-minute retry uses the existing cron bearer secret. Monitor the count and age of unprocessed `affiliate_settlement_jobs` linked to a fulfilled intent. Failed accounting leaves the buyer's order and delivery committed. Correct the underlying problem and invoke the authenticated reconciliation endpoint to resume. Retain the signed event receipts, financial observations, eligibility history and payout selections in backups. For an upgrade from 0012, existing ledger amounts and allocations remain intact. Pre-upgrade source references or historical eligibility that were never captured require manual review.
