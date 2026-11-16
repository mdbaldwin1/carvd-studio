# Legacy migration commands

Use Node 22 or newer. Configure server secrets through the environment only. The exporter requires `LEMON_SQUEEZY_API_KEY`, `LEGACY_TEST_MODE` (`true` or `false`), and `LEMON_SQUEEZY_PRODUCT_MAPPINGS` (a JSON array of explicit `{productId, variantId, productCode: "carvd-studio", planCode: "desktop-v1-perpetual"}` entries). The importer requires the same `LEGACY_TEST_MODE`, plus `DATABASE_URL`, `LICENSE_KEY_HMAC_PEPPER`, and `DEVICE_ID_HMAC_PEPPER` for its destination. A mode mismatch aborts before opening the database.

From the repository root, use npm's silent option so its command banners do not contaminate the JSON stream:

```sh
npm run --silent --workspace=@carvd/api legacy:export |
  npm run --silent --workspace=@carvd/api legacy:import -- --dry-run
```

Use `--apply` instead of `--dry-run` only for the intended destination after inspecting the report. The importer requires exactly one mode, reads one JSON document from stdin (maximum 64 MiB), and closes its database context on success or failure. Dry-run performs destination reconciliation without writes. Repeating an unchanged apply skips existing rows. Reports contain counts and safe provider record IDs; they omit keys, emails, device identifiers, and key hashes. Conflicts produce a nonzero exit status.

The exporter makes read-only, authenticated GET requests to the documented [license keys](https://docs.lemonsqueezy.com/api/license-keys/the-license-key-object), [license key instances](https://docs.lemonsqueezy.com/api/license-key-instances/the-license-key-instance-object), [orders](https://docs.lemonsqueezy.com/api/orders/the-order-object), [order items](https://docs.lemonsqueezy.com/api/order-items/the-order-item-object), and [customers](https://docs.lemonsqueezy.com/api/customers/the-customer-object) resources. It follows [JSON:API pagination](https://docs.lemonsqueezy.com/api/getting-started/responses), checks page totals and instance counts, rejects duplicate provider IDs, refuses cross-origin pagination and redirects, and retries transient GET failures up to three attempts (250/500 ms backoff, 30-second timeout per request). It aborts if authoritative order or customer mode differs from the configured mode. Standalone order-item, license, and instance objects inherit mode from their associated order because their documented schemas do not expose a mode field. If any of these objects explicitly supplies an optional mode, it must agree with the validated parent order.

Provider `inactive` keys are eligible for their first activation; disabled keys stay disabled, and expired keys become revoked. Future expiring licenses and orders containing licensed items with different product/variant mappings are rejected because the v1 persisted manifest cannot represent them safely. The instance's provider `identifier` is retained as its normalized `id` so an existing desktop legacy instance can match during migration; it is not the desktop installation UUID. Reports suppress nonnumeric identifiers.

The normalized manifest is sensitive by design and is the exporter's only stdout output. Diagnostics go to stderr and never include source payloads, secrets, or raw errors. Save real exports only to ignored `.private/` storage, preserve an encrypted archival copy, and do not commit them. Only synthetic fixtures under `test/fixtures` belong in source control. No real export or live-account verification is part of these tests.
