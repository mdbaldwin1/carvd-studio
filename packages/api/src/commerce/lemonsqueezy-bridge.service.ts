import {
  BadRequestException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import { HttpLemonSqueezyAdminClient } from "./lemonsqueezy-admin.client";
import { Configuration } from "../config/configuration";
import type {
  CommerceLicenseSnapshot,
  ProviderLicenseEvent,
} from "../database/contracts";
import { validateLegacyManifest } from "./legacy-import.service";

const invalid = (): never => {
  throw new BadRequestException();
};
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
};
const id = (value: unknown): string => {
  if (
    (typeof value === "string" && /^[1-9]\d{0,29}$/.test(value)) ||
    (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
  )
    return String(value);
  return invalid();
};
const date = (value: unknown): string => {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 19) !== value.slice(0, 19)
  )
    return invalid();
  return value;
};
const text = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const supported = new Set([
  "license_key_created",
  "license_key_updated",
  "order_refunded",
]);

@Injectable()
export class LemonSqueezyBridgeService {
  constructor(
    @Inject(Configuration) private readonly configuration: Configuration,
  ) {}

  async translate(
    headers: Record<string, string | string[] | undefined>,
    payload: unknown,
  ): Promise<ProviderLicenseEvent | null> {
    const envelope = object(payload),
      meta = object(envelope.meta);
    const eventType = text(meta.event_name);
    if (!supported.has(eventType)) return null;
    if (
      headers["x-event-name"] !== undefined &&
      headers["x-event-name"] !== eventType
    )
      invalid();
    const mode = process.env.LEGACY_TEST_MODE;
    if (mode !== "true" && mode !== "false")
      throw new ServiceUnavailableException();
    const testMode = mode === "true";
    let deployment: string;
    try {
      deployment = this.configuration.deploymentEnvironment;
    } catch {
      throw new ServiceUnavailableException();
    }
    if (
      (deployment === "production" && testMode) ||
      meta.test_mode !== testMode
    )
      invalid();
    const resource = object(envelope.data),
      attributes = object(resource.attributes);
    const resourceId = id(resource.id),
      updatedAt = date(attributes.updated_at);
    const checkMode = (a: Record<string, unknown>, required = true) => {
      if ((required || a.test_mode !== undefined) && a.test_mode !== testMode)
        invalid();
    };
    checkMode(attributes, eventType === "order_refunded");
    const payloadSha256 = createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex");
    const event: Omit<ProviderLicenseEvent, "mutation"> = {
      provider: "lemonsqueezy",
      eventType,
      resourceId,
      payloadSha256,
      receivedAt: new Date(),
      eventFingerprint: createHash("sha256")
        .update(
          JSON.stringify([
            "lemonsqueezy",
            eventType,
            resourceId,
            updatedAt,
            payloadSha256,
          ]),
        )
        .digest("hex"),
    };
    if (eventType === "order_refunded") {
      if (resource.type !== "orders") invalid();
      // Partial refunds do not withdraw perpetual access. There is no licensing
      // mutation to deduplicate; subsequent license events still reconcile state.
      if (
        attributes.status === "partial_refund" &&
        attributes.refunded === false
      )
        return null;
      if (attributes.refunded !== true || attributes.status !== "refunded")
        invalid();
      return {
        ...event,
        mutation: {
          type: "refund",
          providerOrderId: resourceId,
          at: new Date(date(attributes.refunded_at)),
        },
      };
    }
    if (resource.type !== "license-keys") invalid();
    const orderId = id(attributes.order_id),
      itemId = id(attributes.order_item_id),
      customerId = id(attributes.customer_id),
      productId = id(attributes.product_id);
    let mappings: CommerceLicenseSnapshot["mappings"];
    try {
      mappings = JSON.parse(
        process.env.LEMON_SQUEEZY_PRODUCT_MAPPINGS ?? "null",
      ) as CommerceLicenseSnapshot["mappings"];
    } catch {
      throw new ServiceUnavailableException();
    }
    if (!Array.isArray(mappings)) throw new ServiceUnavailableException();
    let client: HttpLemonSqueezyAdminClient;
    try {
      client = new HttpLemonSqueezyAdminClient(
        this.configuration.lemonSqueezyApiKey,
        mappings,
        testMode,
      );
    } catch {
      throw new ServiceUnavailableException();
    }
    const related = async (type: string, target: string) => {
      let value: unknown;
      try {
        value = await client.get(`/v1/${type}/${target}`);
      } catch {
        throw new ServiceUnavailableException();
      }
      const row = object(object(value).data);
      if (row.type !== type || id(row.id) !== target) invalid();
      return object(row.attributes);
    };
    // Delivery order is not authoritative: old snapshots may arrive after a
    // disable. Keep the delivery fingerprint, but reconcile current provider state.
    const current = await related("license-keys", resourceId);
    checkMode(current, false);
    date(current.updated_at);
    for (const field of [
      "store_id",
      "order_id",
      "order_item_id",
      "customer_id",
      "product_id",
    ])
      if (id(current[field]) !== id(attributes[field])) invalid();
    const order = await related("orders", orderId);
    const item = await related("order-items", itemId);
    const customer = await related("customers", customerId);
    checkMode(order);
    checkMode(item, false);
    checkMode(customer);
    if (
      id(order.customer_id) !== customerId ||
      id(item.order_id) !== orderId ||
      id(item.product_id) !== productId
    )
      invalid();
    const variantId = id(item.variant_id);
    if (
      !mappings.some(
        (m) =>
          m.productId === productId &&
          m.variantId === variantId &&
          m.productCode === "carvd-studio" &&
          m.planCode === "desktop-v1-perpetual",
      )
    )
      invalid();
    if (
      !["paid", "partial_refund", "refunded"].includes(text(order.status)) ||
      typeof order.refunded !== "boolean" ||
      (order.status === "partial_refund" && order.refunded)
    )
      invalid();
    if (
      !["active", "inactive", "disabled", "expired"].includes(
        text(current.status),
      ) ||
      ![true, false, 0, 1].includes(current.disabled as boolean)
    )
      invalid();
    if (
      current.expires_at !== null &&
      Date.parse(date(current.expires_at)) > Date.now()
    )
      invalid();
    const refunded = order.refunded || order.status === "refunded";
    const status =
      refunded || current.status === "expired" || current.expires_at !== null
        ? "revoked"
        : current.disabled || current.status === "disabled"
          ? "disabled"
          : "active";
    let manifest: CommerceLicenseSnapshot;
    try {
      manifest = validateLegacyManifest({
        version: 1,
        provider: "lemonsqueezy",
        testMode,
        mappings,
        customers: [
          {
            id: customerId,
            email: text(customer.email),
            displayName: text(customer.name),
          },
        ],
        orders: [
          {
            id: orderId,
            customerId,
            productId,
            variantId,
            status: refunded ? "refunded" : "paid",
            purchasedAt: date(order.created_at),
            refundedAt: refunded ? date(order.refunded_at) : null,
          },
        ],
        licenses: [
          {
            id: resourceId,
            orderId,
            key: text(current.key),
            status,
            activationLimit: current.activation_limit,
            createdAt: date(current.created_at),
            sourceUpdatedAt: date(current.updated_at),
          },
        ],
        instances: [],
      });
    } catch {
      throw new BadRequestException();
    }
    return { ...event, mutation: { type: "upsert", manifest } };
  }
}
