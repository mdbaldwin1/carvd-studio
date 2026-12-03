import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  primaryKey,
  foreignKey,
  boolean,
  check,
  date,
  jsonb,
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
    keyFormatVersion: integer("key_format_version"),
    keyLastFour: text("key_last_four").notNull(),
    keySuffixSafe: boolean("key_suffix_safe").notNull().default(false),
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
    adminRevokedAt: time("admin_revoked_at"),
    adminActivationLimit: integer("admin_activation_limit"),
    replacedByLicenseId: uuid("replaced_by_license_id")
      .unique()
      .references((): AnyPgColumn => licenses.id),
    migrationReplacementUsedAt: time("migration_replacement_used_at"),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("license_source_id").on(t.source, t.sourceLicenseId),
    check("license_key_hmac", sql`${t.keyHmac} ~ '^[a-f0-9]{64}$'`),
    check("license_key_suffix", sql`length(${t.keyLastFour}) <= 4`),
    check(
      "license_replaced_status",
      sql`${t.replacedByLicenseId} is null or (${t.replacedByLicenseId} <> ${t.id} and ${t.status} = 'revoked')`,
    ),
    check(
      "license_admin_overrides",
      sql`(${t.adminRevokedAt} is null or ${t.status} = 'revoked') and (${t.adminActivationLimit} is null or ${t.adminActivationLimit} = ${t.activationLimit})`,
    ),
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
export const certificateIssuances = pgTable(
  "certificate_issuances",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    activationId: uuid("activation_id")
      .notNull()
      .references(() => activations.id),
    issuedAt: time("issued_at").notNull(),
  },
  (t) => [
    index("certificate_issuance_activation").on(t.activationId),
    index("certificate_issuance_time").on(t.issuedAt, t.id),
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

// Short-lived sliding-window entries are separate from immutable successful-command receipts.
export const adminCommandAttempts = pgTable(
  "admin_command_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: text("actor_id").notNull(),
    action: text("action").notNull(),
    targetScope: text("target_scope"),
    attemptedAt: time("attempted_at")
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index("admin_attempt_actor_window").on(t.actorId, t.action, t.attemptedAt),
    index("admin_attempt_target_window")
      .on(t.targetScope, t.action, t.attemptedAt)
      .where(sql`${t.targetScope} is not null`),
    index("admin_attempt_expiry").on(t.attemptedAt),
  ],
);

// A committed audit event is also the receipt for its scoped idempotency key.
export const adminAuditEvents = pgTable(
  "admin_audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: text("actor_id").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    requestId: text("request_id").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
    idempotencyHash: text("idempotency_hash").notNull(),
    payloadHash: text("payload_hash").notNull(),
    resultId: uuid("result_id").notNull(),
    metadata: jsonb("metadata").notNull(),
  },
  (t) => [
    index("admin_audit_time").on(t.createdAt, t.id),
    unique("admin_audit_idempotency").on(
      t.actorId,
      t.action,
      t.targetType,
      t.targetId,
      t.idempotencyHash,
    ),
    check(
      "admin_audit_hashes",
      sql`${t.idempotencyHash} ~ '^[a-f0-9]{64}$' and ${t.payloadHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "admin_audit_metadata",
      sql`(
    (${t.action} = 'license.issue' and ${t.targetType} = 'customer'
      and jsonb_typeof(${t.metadata}->'activationLimit') = 'number'
      and (${t.metadata}->>'activationLimit') ~ '^[1-9][0-9]{0,9}$'
      and ${t.metadata} = jsonb_build_object('licenseId', ${t.resultId}, 'activationLimit', ${t.metadata}->'activationLimit'))
    or (${t.action} = 'license.replace' and ${t.targetType} = 'license'
      and ${t.metadata} = jsonb_build_object('successorLicenseId', ${t.resultId}, 'offlineCertificatesRemainValid', true))
    or (${t.action} = 'license.limit' and ${t.targetType} = 'license' and ${t.resultId} = ${t.targetId}
      and jsonb_typeof(${t.metadata}->'activationLimit') = 'number'
      and (${t.metadata}->>'activationLimit') ~ '^[1-9][0-9]{0,9}$'
      and ${t.metadata} = jsonb_build_object('activationLimit', ${t.metadata}->'activationLimit'))
    or (${t.action} in ('license.reveal','license.revoke') and ${t.targetType} = 'license' and ${t.resultId} = ${t.targetId} and ${t.metadata} = '{}'::jsonb)
    or (${t.action} = 'customer.reveal-email' and ${t.targetType} = 'customer' and ${t.resultId} = ${t.targetId} and ${t.metadata} = '{}'::jsonb)
    or (${t.action} = 'device.deactivate' and ${t.targetType} = 'device' and ${t.resultId} = ${t.targetId} and ${t.metadata} = '{}'::jsonb)
    or (${t.action} in ('affiliate.approve','affiliate.payout','affiliate.adjust','affiliate.suspend','affiliate.coupon','affiliate.complimentary','affiliate.terms','affiliate.review','affiliate.code','affiliate.note','affiliate.reserve','affiliate.abandon') and ${t.targetType} = 'affiliate' and ${t.metadata} = '{}'::jsonb)
    or (${t.action} = 'affiliate.invite' and ${t.targetType} = 'affiliate_invitation' and ${t.resultId} = ${t.targetId} and ${t.metadata} = '{}'::jsonb)
    or (${t.action} = 'license.resend' and ${t.targetType} = 'license' and ${t.metadata} = '{}'::jsonb)
  ) is true`,
    ),
  ],
);

const authTimestamps = () => ({
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
});
export const authUsers = pgTable("auth_users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  ...authTimestamps(),
});
const authUserId = () =>
  text("user_id")
    .notNull()
    .references(() => authUsers.id, { onDelete: "cascade" });
export const authRestoreQuarantines = pgTable("auth_restore_quarantines", {
  userId: authUserId().primaryKey(),
  quarantinedAt: time("quarantined_at").defaultNow().notNull(),
});
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    userId: authUserId(),
    token: text("token").notNull().unique(),
    expiresAt: time("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    // Application-owned. Better Auth must never copy this to a rotated session.
    totpVerifiedAt: time("totp_verified_at"),
    ...authTimestamps(),
  },
  (t) => [index("auth_session_user").on(t.userId)],
);
export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text("id").primaryKey(),
    userId: authUserId(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    ...authTimestamps(),
  },
  (t) => [
    index("auth_account_user").on(t.userId),
    unique("auth_account_identity").on(t.providerId, t.accountId),
  ],
);
export const authVerifications = pgTable(
  "auth_verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: time("expires_at").notNull(),
    ...authTimestamps(),
  },
  (t) => [index("auth_verification_identifier").on(t.identifier)],
);
export const authTwoFactors = pgTable(
  "auth_two_factors",
  {
    id: text("id").primaryKey(),
    userId: authUserId().unique(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    verified: boolean("verified").default(true),
    failedVerificationCount: integer("failed_verification_count").default(0),
    lockedUntil: time("locked_until"),
  },
  (t) => [index("auth_two_factor_secret").on(t.secret)],
);
export const authRateLimits = pgTable("auth_rate_limits", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});
export const applicationRole = pgEnum("application_role", [
  "customer",
  "affiliate",
  "admin",
]);
export const appProfiles = pgTable("app_profiles", {
  userId: authUserId().primaryKey(),
  role: applicationRole("role").notNull().default("customer"),
  suspended: boolean("suspended").notNull().default(false),
});
// A first-admin promotion is consumed permanently, including after demotion.
export const adminBootstrap = pgTable(
  "admin_bootstrap",
  {
    singleton: boolean("singleton").primaryKey().default(true),
    userId: text("user_id").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (t) => [check("admin_bootstrap_singleton", sql`${t.singleton} is true`)],
);

// Retain the server-owned mapping and redirect origin that were offered at creation.
// A retried Checkout must use identical Stripe parameters after configuration rotates.
export const stripePurchaseIntents = pgTable(
  "stripe_purchase_intents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    idempotencyHash: text("idempotency_hash").notNull().unique(),
    requestHash: text("request_hash").notNull(),
    attributionId: uuid("attribution_id"),
    offerPrice: text("offer_price").notNull(),
    offerProduct: text("offer_product").notNull(),
    allowPromotionCodes: boolean("allow_promotion_codes")
      .notNull()
      .default(false),
    offerUnitAmount: integer("offer_unit_amount"),
    offerCurrency: text("offer_currency"),
    adjustmentVersion: integer("adjustment_version").notNull().default(0),
    siteOrigin: text("site_origin").notNull(),
    sessionId: text("session_id").unique(),
    paymentId: text("payment_id").unique(),
    purchaseId: uuid("purchase_id")
      .unique()
      .references(() => purchases.id),
    status: text("status").notNull().default("pending"),
    currency: text("currency"),
    netAmount: integer("net_amount"),
    totalAmount: integer("total_amount"),
    fullyRefundedAt: time("fully_refunded_at"),
    refundedAmount: integer("refunded_amount").notNull().default(0),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "stripe_intent_state",
      sql`${t.status} in ('pending','failed','fulfilled')`,
    ),
    check(
      "stripe_intent_amounts",
      sql`${t.refundedAmount} >= 0 and ${t.netAmount} >= 0 and ${t.totalAmount} >= ${t.refundedAmount}`,
    ),
  ],
);
export const stripeDisputes = pgTable(
  "stripe_disputes",
  {
    id: text("id").primaryKey(),
    intentId: uuid("intent_id")
      .notNull()
      .references(() => stripePurchaseIntents.id),
    state: text("state").notNull(),
  },
  (t) => [
    index("stripe_dispute_intent").on(t.intentId),
    check(
      "stripe_dispute_state",
      sql`${t.state} in ('open','won','lost','warning_closed')`,
    ),
  ],
);
export const stripeCheckoutLimits = pgTable(
  "stripe_checkout_limits",
  {
    scope: text("scope").primaryKey(),
    windowStart: time("window_start").notNull(),
    attempts: integer("attempts").notNull(),
  },
  (t) => [index("stripe_checkout_limit_expiry").on(t.windowStart)],
);

export const deliveryOutbox = pgTable(
  "delivery_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    licenseId: uuid("license_id")
      .notNull()
      .references(() => licenses.id),
    recipientHash: text("recipient_hash").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: time("available_at").notNull().defaultNow(),
    leaseId: uuid("lease_id"),
    createdAt: time("created_at").notNull().defaultNow(),
    finishedAt: time("finished_at"),
    messageId: text("message_id"),
  },
  (t) => [
    check(
      "delivery_status",
      sql`${t.status} in ('pending','leased','sent','failed')`,
    ),
    check(
      "delivery_lease",
      sql`(${t.status}='leased')=(${t.leaseId} is not null)`,
    ),
    check(
      "delivery_terminal",
      sql`(${t.status} in ('sent','failed'))=(${t.finishedAt} is not null)`,
    ),
    check("delivery_attempts", sql`${t.attempts} between 0 and 8`),
    check(
      "delivery_recipient_hash",
      sql`${t.recipientHash} ~ '^[a-f0-9]{64}$'`,
    ),
    index("delivery_due")
      .on(t.availableAt, t.id)
      .where(sql`${t.status} in ('pending','leased')`),
  ],
);

const identifier = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => time("created_at").notNull().defaultNow();
export const affiliateTerms = pgTable(
  "affiliate_terms",
  {
    version: text("version").primaryKey(),
    agreement: text("agreement").notNull(),
    disclosure: text("disclosure").notNull(),
    rateBps: integer("rate_bps").notNull(),
    windowDays: integer("window_days").notNull(),
    holdDays: integer("hold_days").notNull(),
    basis: text("basis").notNull(),
  },
  (t) => [
    check(
      "affiliate_terms_bounds",
      sql`${t.rateBps} between 0 and 10000 and ${t.windowDays} between 1 and 365 and ${t.holdDays} between 0 and 365`,
    ),
  ],
);
export const affiliateInvitations = pgTable("affiliate_invitations", {
  id: identifier(),
  emailHash: text("email_hash").notNull(),
  claimHash: text("claim_hash"),
  version: text("version")
    .notNull()
    .references(() => affiliateTerms.version),
  createdAt: createdAt(),
});
export const affiliateMembers = pgTable("affiliate_members", {
  id: uuid("id")
    .primaryKey()
    .references(() => affiliateInvitations.id),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => authUsers.id),
  version: text("version")
    .notNull()
    .references(() => affiliateTerms.version),
  acceptedAt: time("accepted_at").notNull().defaultNow(),
  offeredVersion: text("offered_version").references(
    () => affiliateTerms.version,
  ),
  code: text("code").unique(),
  note: text("note"),
  complimentaryLicenseId: uuid("complimentary_license_id").references(
    () => licenses.id,
  ),
});
export const affiliateTokens = pgTable(
  "affiliate_tokens",
  {
    id: identifier(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateMembers.id),
    tokenHash: text("token_hash").notNull().unique(),
    issuedAt: time("issued_at").notNull().defaultNow(),
    expiresAt: time("expires_at").notNull(),
    revokedAt: time("revoked_at"),
  },
  (t) => [
    index("affiliate_token_expiry").on(t.expiresAt),
    index("affiliate_token_member").on(t.affiliateId),
  ],
);
export const affiliateClicks = pgTable(
  "affiliate_clicks",
  {
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateMembers.id),
    day: text("day").notNull(),
    count: integer("count").notNull(),
  },
  (t) => [unique("affiliate_click_day").on(t.affiliateId, t.day)],
);
export const affiliateCoupons = pgTable("affiliate_coupons", {
  boundAt: time("bound_at").notNull().defaultNow(),
  coupon: text("coupon").primaryKey(),
  affiliateId: uuid("affiliate_id")
    .notNull()
    .references(() => affiliateMembers.id),
});
export const affiliateSales = pgTable(
  "affiliate_sales",
  {
    purchaseId: uuid("purchase_id")
      .primaryKey()
      .references(() => purchases.id),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateMembers.id),
    version: text("version")
      .notNull()
      .references(() => affiliateTerms.version),
    rateBps: integer("rate_bps").notNull(),
    windowDays: integer("window_days").notNull(),
    holdDays: integer("hold_days").notNull(),
    basis: text("basis").notNull(),
    currency: text("currency").notNull(),
    exponent: integer("exponent").notNull(),
    net: bigint("net", { mode: "bigint" }).notNull(),
    total: bigint("total", { mode: "bigint" }).notNull(),
    evidence: text("evidence").notNull(),
    evidenceDetails: jsonb("evidence_details"),
    eligibility: text("eligibility").notNull(),
    maturesAt: time("matures_at").notNull(),
  },
  (t) => [
    index("affiliate_sale_member").on(t.affiliateId),
    check(
      "affiliate_sale_snapshot",
      sql`${t.currency} ~ '^[A-Z]{3}$' and ${t.exponent} between 0 and 3 and ${t.net} between 0 and ${t.total} and ${t.total}>0 and ${t.evidence} in ('click','coupon') and ${t.eligibility} in ('self_review','eligible')`,
    ),
  ],
);
export const affiliateEntries = pgTable(
  "affiliate_entries",
  {
    id: identifier(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateMembers.id),
    purchaseId: uuid("purchase_id").references(() => affiliateSales.purchaseId),
    kind: text("kind").notNull(),
    currency: text("currency").notNull(),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    source: jsonb("source"),
    reason: text("reason"),
    reference: text("reference"),
    payoutMethod: text("payout_method"),
    paidOn: date("paid_on"),
    maturesAt: time("matures_at").notNull(),
    createdAt: time("created_at")
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index("affiliate_entry_member").on(t.affiliateId, t.currency),
    index("affiliate_entry_purchase").on(t.purchaseId),
    uniqueIndex("affiliate_earned_purchase")
      .on(t.purchaseId)
      .where(sql`${t.kind}='earned'`),
    check(
      "affiliate_payout_fields",
      sql`case when ${t.kind}='payout' then ${t.paidOn} is not null and ${t.payoutMethod} is not null and ${t.payoutMethod} in ('bank_transfer','check','payment_service','other') and ${t.reference} ~ '^batch-[a-zA-Z0-9_-]{1,48}$' else ${t.paidOn} is null and ${t.payoutMethod} is null end`,
    ),
    check("affiliate_entry_currency", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    uniqueIndex("affiliate_batch_reference")
      .on(t.affiliateId, t.currency, t.reference)
      .where(sql`${t.kind}='payout'`),
    check(
      "affiliate_entry_contract",
      sql`(${t.kind}='earned' and ${t.amount}>0 and ${t.purchaseId} is not null and ${t.reason} is null and ${t.reference} is null)
    or (${t.kind}='refund_adjustment' and ${t.amount}<>0 and ${t.purchaseId} is not null and ${t.reason} is null and ${t.reference} is null)
    or (${t.kind}='manual_adjustment' and ${t.amount}<>0 and ${t.purchaseId} is null and ${t.reason} in ('rounding_correction','sale_correction','payout_correction','contract_correction') and ${t.reason} is not null and ${t.reference} is null)
    or (${t.kind}='payout' and ${t.amount}<0 and ${t.purchaseId} is null and ${t.reason} is null and ${t.reference} is not null)`,
    ),
  ],
);
export const affiliateApprovals = pgTable("affiliate_approvals", {
  entryId: uuid("entry_id")
    .primaryKey()
    .references(() => affiliateEntries.id),
  createdAt: createdAt(),
});
export const affiliateAllocations = pgTable("affiliate_allocations", {
  entryId: uuid("entry_id")
    .primaryKey()
    .references(() => affiliateApprovals.entryId),
  payoutId: uuid("payout_id")
    .notNull()
    .references(() => affiliateEntries.id),
});

export const affiliateAcceptances = pgTable(
  "affiliate_acceptances",
  {
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateMembers.id),
    version: text("version")
      .notNull()
      .references(() => affiliateTerms.version),
    acceptedAt: time("accepted_at").notNull().defaultNow(),
  },
  (t) => [unique("affiliate_acceptance_version").on(t.affiliateId, t.version)],
);

export const affiliateReviews = pgTable(
  "affiliate_reviews",
  {
    purchaseId: uuid("purchase_id")
      .primaryKey()
      .references(() => affiliateSales.purchaseId),
    decision: text("decision").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      "affiliate_review_decision",
      sql`${t.decision} in ('approve','decline')`,
    ),
  ],
);

export const customerAccounts = pgTable("customer_accounts", {
  userId: text("user_id")
    .primaryKey()
    .references(() => authUsers.id),
  customerId: uuid("customer_id")
    .notNull()
    .unique()
    .references(() => customers.id),
});

export const affiliateEligibility = pgTable(
  "affiliate_eligibility",
  {
    sequence: bigserial("sequence", { mode: "bigint" }).primaryKey(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateMembers.id),
    active: boolean("active").notNull(),
    effectiveAt: time("effective_at")
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index("affiliate_eligibility_at").on(
      t.affiliateId,
      t.effectiveAt,
      t.sequence,
    ),
  ],
);
export const affiliateIdentityHistory = pgTable(
  "affiliate_identity_history",
  {
    sequence: bigserial("sequence", { mode: "bigint" }).primaryKey(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateMembers.id),
    sealedDigest: text("sealed_digest").notNull(),
    customerId: uuid("customer_id"),
    effectiveAt: time("effective_at")
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index("affiliate_identity_at").on(t.affiliateId, t.effectiveAt, t.sequence),
  ],
);
export const affiliateSettlementJobs = pgTable(
  "affiliate_settlement_jobs",
  {
    sequence: bigserial("sequence", { mode: "bigint" }).primaryKey(),
    receiptId: uuid("receipt_id")
      .notNull()
      .unique()
      .references(() => providerEvents.id),
    intentId: uuid("intent_id").notNull(),
    sale: boolean("sale").notNull(),
    buyerTag: text("buyer_tag"),
    buyerCustomerId: uuid("buyer_customer_id"),
    coupons: jsonb("coupons").notNull(),
    refunded: integer("refunded").notNull(),
    disputed: boolean("disputed").notNull(),
    source: jsonb("source").notNull(),
    processedAt: time("processed_at"),
    lastAttemptAt: time("last_attempt_at"),
  },
  (t) => [
    foreignKey({
      name: "affiliate_job_intent_fk",
      columns: [t.intentId],
      foreignColumns: [stripePurchaseIntents.id],
    }),
    index("affiliate_settlement_pending")
      .on(t.intentId, t.sequence)
      .where(sql`${t.processedAt} is null`),
  ],
);
export const affiliatePayoutBatches = pgTable(
  "affiliate_payout_batches",
  {
    id: identifier(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateMembers.id),
    currency: text("currency").notNull(),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    state: text("state").notNull().default("preparing"),
    createdAt: createdAt(),
    payoutId: uuid("payout_id")
      .unique()
      .references(() => affiliateEntries.id),
  },
  (t) => [
    uniqueIndex("one_reserved_currency")
      .on(t.affiliateId, t.currency)
      .where(sql`${t.state} in ('preparing','reserved')`),
    check(
      "affiliate_batch_state",
      sql`${t.amount}>0 and ${t.state} in ('preparing','reserved','recorded','abandoned') and (${t.state}='recorded')=(${t.payoutId} is not null)`,
    ),
  ],
);
export const affiliatePayoutSelection = pgTable(
  "affiliate_payout_selection",
  {
    batchId: uuid("batch_id").notNull(),
    entryId: uuid("entry_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.batchId, t.entryId] }),
    foreignKey({
      name: "affiliate_selection_batch_fk",
      columns: [t.batchId],
      foreignColumns: [affiliatePayoutBatches.id],
    }),
    foreignKey({
      name: "affiliate_selection_approved_fk",
      columns: [t.entryId],
      foreignColumns: [affiliateApprovals.entryId],
    }),
  ],
);
