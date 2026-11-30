import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const provider = pgEnum("commerce_provider", [
  "lemonsqueezy",
  "stripe",
  "manual",
]);
export const billingType = pgEnum("billing_type", [
  "perpetual",
  "subscription",
]);
export const purchaseStatus = pgEnum("purchase_status", [
  "paid",
  "refunded",
  "disputed",
  "void",
]);
export const entitlementSource = pgEnum("entitlement_source", [
  "purchase",
  "subscription",
  "manual",
]);
export const entitlementStatus = pgEnum("entitlement_status", [
  "active",
  "suspended",
  "revoked",
]);
export const licenseStatus = pgEnum("license_status", [
  "active",
  "disabled",
  "revoked",
]);
const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" });

export const customers = pgTable(
  "customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    emailHash: text("email_hash").notNull(),
    displayName: text("display_name").notNull(),
    stripeCustomerId: text("stripe_customer_id").unique(),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [check("customer_email_hash", sql`${t.emailHash} ~ '^[a-f0-9]{64}$'`)],
);

export const products = pgTable("products", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
});
export const plans = pgTable("plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  productId: uuid("product_id")
    .notNull()
    .references(() => products.id),
  code: text("code").notNull().unique(),
  billingType: billingType("billing_type").notNull(),
});
export const purchases = pgTable(
  "purchases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id),
    provider: provider("provider").notNull(),
    providerOrderId: text("provider_order_id").notNull(),
    status: purchaseStatus("status").notNull(),
    purchasedAt: time("purchased_at").notNull(),
    refundedAt: time("refunded_at"),
  },
  (t) => [unique("purchase_provider_order").on(t.provider, t.providerOrderId)],
);
export const entitlements = pgTable(
  "entitlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id),
    code: text("code").notNull(),
    sourceType: entitlementSource("source_type").notNull(),
    sourceId: uuid("source_id").notNull(),
    status: entitlementStatus("status").notNull(),
    startsAt: time("starts_at"),
    endsAt: time("ends_at"),
  },
  (t) => [
    unique("entitlement_source_grant").on(t.code, t.sourceType, t.sourceId),
    index("entitlement_customer_code").on(t.customerId, t.code),
    check(
      "entitlement_dates",
      sql`${t.endsAt} is null or ${t.startsAt} is null or ${t.endsAt} > ${t.startsAt}`,
    ),
  ],
);
export const licenses = pgTable(
  "licenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id),
    entitlementId: uuid("entitlement_id")
      .notNull()
      .references(() => entitlements.id),
    keyHmac: text("key_hmac").notNull().unique(),
    keyLastFour: text("key_last_four").notNull(),
    activationLimit: integer("activation_limit").notNull(),
    status: licenseStatus("status").notNull(),
    source: provider("source").notNull(),
    sourceLicenseId: text("source_license_id"),
    // Keep the provider's microseconds; JavaScript Date cannot represent them.
    sourceUpdatedAt: timestamp("source_updated_at", {
      withTimezone: true,
      mode: "string",
      precision: 6,
    }),
    sourceInstancesUpdatedAt: timestamp("source_instances_updated_at", {
      withTimezone: true,
      mode: "string",
      precision: 6,
    }),
    migrationReplacementUsedAt: time("migration_replacement_used_at"),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("license_source_id").on(t.source, t.sourceLicenseId),
    check("license_key_hmac", sql`${t.keyHmac} ~ '^[a-f0-9]{64}$'`),
    check("license_key_suffix", sql`length(${t.keyLastFour}) <= 4`),
    check("license_activation_limit", sql`${t.activationLimit} > 0`),
  ],
);
export const activations = pgTable(
  "activations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    licenseId: uuid("license_id")
      .notNull()
      .references(() => licenses.id),
    deviceIdHash: text("device_id_hash").notNull(),
    deviceName: text("device_name").notNull(),
    legacyInstanceId: text("legacy_instance_id"),
    activatedAt: time("activated_at").notNull().defaultNow(),
    deactivatedAt: time("deactivated_at"),
    carvdActivatedAt: time("carvd_activated_at"),
    carvdDeactivatedAt: time("carvd_deactivated_at"),
  },
  (t) => [
    uniqueIndex("active_license_device")
      .on(t.licenseId, t.deviceIdHash)
      .where(sql`${t.deactivatedAt} is null`),
    unique("activation_legacy_instance").on(t.licenseId, t.legacyInstanceId),
    index("activation_license").on(t.licenseId),
    check("activation_device_hash", sql`${t.deviceIdHash} ~ '^[a-f0-9]{64}$'`),
  ],
);
export const legacyActivationReleases = pgTable(
  "legacy_activation_releases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    licenseId: uuid("license_id")
      .notNull()
      .references(() => licenses.id),
    legacyInstanceId: text("legacy_instance_id").notNull(),
    releasedAt: time("released_at").notNull(),
  },
  (t) => [
    unique("legacy_activation_release_identity").on(
      t.licenseId,
      t.legacyInstanceId,
    ),
  ],
);
export const providerEvents = pgTable(
  "provider_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: provider("provider").notNull(),
    eventFingerprint: text("event_fingerprint").notNull(),
    eventType: text("event_type").notNull(),
    resourceId: text("resource_id").notNull(),
    payloadSha256: text("payload_sha256").notNull(),
    receivedAt: time("received_at").notNull().defaultNow(),
    processedAt: time("processed_at"),
  },
  (t) => [
    unique("provider_event_fingerprint").on(t.provider, t.eventFingerprint),
    check("provider_payload_hash", sql`${t.payloadSha256} ~ '^[a-f0-9]{64}$'`),
  ],
);

const encryptedColumns = () => ({
  keyVersion: text("key_version").notNull(),
  nonce: text("nonce").notNull(),
  authTag: text("auth_tag").notNull(),
  ciphertext: text("ciphertext").notNull(),
});
export const customerSecrets = pgTable("customer_secrets", {
  customerId: uuid("customer_id")
    .primaryKey()
    .references(() => customers.id, { onDelete: "cascade" }),
  ...encryptedColumns(),
});
export const licenseSecrets = pgTable("license_secrets", {
  licenseId: uuid("license_id")
    .primaryKey()
    .references(() => licenses.id, { onDelete: "cascade" }),
  ...encryptedColumns(),
});
