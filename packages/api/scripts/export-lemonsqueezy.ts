import { setTimeout as delay } from "node:timers/promises";
import {
  validateLegacyManifest,
  type LegacyLicenseManifestV1,
} from "../src/commerce/legacy-import.service";
export interface LemonSqueezyAdminClient {
  mappings: LegacyLicenseManifestV1["mappings"];
  testMode: boolean;
  get(path: string): Promise<unknown>;
}
export class HttpLemonSqueezyAdminClient implements LemonSqueezyAdminClient {
  constructor(
    private key: string,
    public mappings: LegacyLicenseManifestV1["mappings"],
    public testMode: boolean,
    private fetcher: typeof globalThis.fetch = globalThis.fetch,
    private pause: (ms: number) => Promise<void> = delay,
  ) {}
  async get(path: string): Promise<unknown> {
    const url = sourceUrl(path);
    for (let attempt = 0; attempt < 3; attempt++) {
      let response: Awaited<ReturnType<typeof globalThis.fetch>>;
      try {
        response = await this.fetcher(url, {
          method: "GET",
          headers: {
            Accept: "application/vnd.api+json",
            Authorization: `Bearer ${this.key}`,
          },
          redirect: "error",
          signal: globalThis.AbortSignal.timeout(30_000),
        });
      } catch (error) {
        if (
          attempt < 2 &&
          (error instanceof TypeError ||
            (error instanceof Error && error.name === "TimeoutError"))
        ) {
          await this.pause(250 * 2 ** attempt);
          continue;
        }
        throw new Error("lemonsqueezy_request_failed");
      }
      if (response.ok) {
        try {
          return await response.json();
        } catch {
          throw new Error("lemonsqueezy_source_invalid");
        }
      }
      await response.body?.cancel();
      if (attempt < 2 && [429, 500, 502, 503, 504].includes(response.status)) {
        await this.pause(250 * 2 ** attempt);
        continue;
      }
      throw new Error("lemonsqueezy_request_failed");
    }
    throw new Error("lemonsqueezy_request_failed");
  }
}
const invalid = (): never => {
  throw new Error("lemonsqueezy_source_invalid");
};
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
};
const string = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const id = (value: unknown): string => {
  if (
    (typeof value === "number" && Number.isSafeInteger(value) && value > 0) ||
    (typeof value === "string" && /^[1-9]\d*$/.test(value))
  )
    return String(value);
  return invalid();
};
function sourceUrl(path: string): URL {
  const url = new URL(path, "https://api.lemonsqueezy.com");
  if (
    url.origin !== "https://api.lemonsqueezy.com" ||
    url.username ||
    url.password ||
    url.hash ||
    !/^\/v1\/(?:license-keys|license-key-instances|orders|order-items|customers)(?:\/[1-9]\d*)?$/.test(
      url.pathname,
    )
  )
    invalid();
  return url;
}
interface Resource {
  id: string;
  attributes: Record<string, unknown>;
}
function resource(value: unknown, type: string): Resource {
  const row = object(value);
  if (row.type !== type) invalid();
  return { id: id(row.id), attributes: object(row.attributes) };
}
async function list(
  client: LemonSqueezyAdminClient,
  type: string,
): Promise<Resource[]> {
  const rows: Resource[] = [],
    seen = new Set<string>();
  const recordIds = new Set<string>();
  let path: string | null = `/v1/${type}`;
  while (path) {
    const url = sourceUrl(path);
    if (
      url.pathname !== `/v1/${type}` ||
      seen.has(url.href) ||
      seen.size >= 10_000
    )
      invalid();
    seen.add(url.href);
    const page = object(await client.get(path));
    if (!Array.isArray(page.data)) invalid();
    for (const value of page.data as unknown[]) {
      const row = resource(value, type);
      if (recordIds.has(row.id)) invalid();
      recordIds.add(row.id);
      rows.push(row);
    }
    const next = object(page.links).next;
    const pagination = object(object(page.meta).page);
    if (
      !Number.isInteger(pagination.currentPage) ||
      !Number.isInteger(pagination.lastPage) ||
      !Number.isInteger(pagination.total) ||
      pagination.currentPage !== seen.size ||
      (pagination.lastPage as number) < seen.size ||
      (pagination.total as number) < rows.length
    )
      invalid();
    if (next === null || next === undefined) {
      if (pagination.lastPage !== seen.size || pagination.total !== rows.length)
        invalid();
    } else if (pagination.lastPage === seen.size) invalid();
    if (next === null || next === undefined) path = null;
    else {
      const url = sourceUrl(string(next));
      path = url.pathname + decodeURI(url.search);
    }
  }
  return rows;
}
export async function exportLemonSqueezyManifest(
  client: LemonSqueezyAdminClient,
): Promise<LegacyLicenseManifestV1> {
  try {
    const keys = await list(client, "license-keys");
    const instances = await list(client, "license-key-instances");
    const manifest: LegacyLicenseManifestV1 = {
      version: 1,
      provider: "lemonsqueezy",
      testMode: client.testMode,
      mappings: client.mappings,
      customers: [],
      orders: [],
      licenses: [],
      instances: [],
    };
    const cache = new Map<string, Resource>();
    const related = async (type: string, value: unknown) => {
      const target = id(value),
        path = `/v1/${type}/${target}`;
      if (!cache.has(path)) {
        const row = resource(object(await client.get(path)).data, type);
        if (row.id !== target) invalid();
        cache.set(path, row);
      }
      return cache.get(path)!;
    };
    const mode = (attributes: Record<string, unknown>, required = true) => {
      if (
        (required || attributes.test_mode !== undefined) &&
        attributes.test_mode !== client.testMode
      )
        invalid();
    };
    for (const key of keys) {
      const a = key.attributes;
      mode(a, false);
      const order = await related("orders", a.order_id),
        oa = order.attributes;
      const item = await related("order-items", a.order_item_id),
        ia = item.attributes;
      const customer = await related("customers", oa.customer_id),
        ca = customer.attributes;
      mode(oa);
      // Standalone order items inherit mode from their validated parent order.
      mode(ia, false);
      mode(ca);
      if (
        id(a.customer_id) !== customer.id ||
        id(ia.order_id) !== order.id ||
        id(ia.product_id) !== id(a.product_id)
      )
        invalid();
      if (
        !["paid", "refunded"].includes(string(oa.status)) ||
        typeof oa.refunded !== "boolean"
      )
        invalid();
      const normalizedOrder: LegacyLicenseManifestV1["orders"][number] = {
        id: order.id,
        customerId: customer.id,
        productId: id(ia.product_id),
        variantId: id(ia.variant_id),
        status: oa.refunded || oa.status === "refunded" ? "refunded" : "paid",
        purchasedAt: string(oa.created_at),
        refundedAt: oa.refunded_at === null ? null : string(oa.refunded_at),
      };
      const existingOrder = manifest.orders.find((row) => row.id === order.id);
      // The v1 persistence contract represents one mapped product/variant per order.
      if (
        existingOrder &&
        JSON.stringify(existingOrder) !== JSON.stringify(normalizedOrder)
      )
        invalid();
      if (!existingOrder) manifest.orders.push(normalizedOrder);
      if (!manifest.customers.some((row) => row.id === customer.id))
        manifest.customers.push({
          id: customer.id,
          email: string(ca.email),
          displayName: string(ca.name),
        });
      if (
        !["active", "inactive", "disabled", "expired"].includes(
          string(a.status),
        ) ||
        ![true, false, 0, 1].includes(a.disabled as boolean)
      )
        invalid();
      if (a.expires_at !== null) {
        const expiry = Date.parse(string(a.expires_at));
        // Future expiring licenses cannot be represented safely as perpetual grants.
        if (!Number.isFinite(expiry) || expiry > Date.now()) invalid();
      }
      const status =
        a.status === "expired" || a.expires_at !== null
          ? "revoked"
          : a.disabled || a.status === "disabled"
            ? "disabled"
            : "active";
      manifest.licenses.push({
        id: key.id,
        orderId: order.id,
        key: string(a.key),
        status,
        activationLimit: a.activation_limit as number,
        createdAt: string(a.created_at),
      });
      const owned = instances.filter(
        (row) => id(row.attributes.license_key_id) === key.id,
      );
      if (
        !Number.isInteger(a.instances_count) ||
        a.instances_count !== owned.length
      )
        invalid();
    }
    for (const instance of instances) {
      const a = instance.attributes;
      mode(a, false);
      manifest.instances.push({
        id: string(a.identifier),
        licenseId: id(a.license_key_id),
        deviceName: string(a.name),
        activatedAt: string(a.created_at),
        deactivatedAt: null,
      });
    }
    for (const name of [
      "customers",
      "orders",
      "licenses",
      "instances",
    ] as const)
      manifest[name].sort((a, b) => a.id.localeCompare(b.id));
    return validateLegacyManifest(manifest);
  } catch {
    return invalid();
  }
}
export function legacyTestMode(
  env: Record<string, string | undefined>,
): boolean {
  if (!["true", "false"].includes(env.LEGACY_TEST_MODE ?? ""))
    throw new Error("legacy_mode_required");
  return env.LEGACY_TEST_MODE === "true";
}
export async function runExport(
  args: string[],
  env: Record<string, string | undefined>,
  io: { stdout: (s: string) => void; stderr: (s: string) => void },
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<number> {
  try {
    if (args.length || !env.LEMON_SQUEEZY_API_KEY?.trim())
      throw new Error("export_configuration_invalid");
    const mappings = JSON.parse(
      env.LEMON_SQUEEZY_PRODUCT_MAPPINGS ?? "null",
    ) as LegacyLicenseManifestV1["mappings"];
    const testMode = legacyTestMode(env);
    validateLegacyManifest({
      version: 1,
      provider: "lemonsqueezy",
      testMode,
      mappings,
      customers: [],
      orders: [],
      licenses: [],
      instances: [],
    });
    const manifest = await exportLemonSqueezyManifest(
      new HttpLemonSqueezyAdminClient(
        env.LEMON_SQUEEZY_API_KEY,
        mappings,
        testMode,
        fetcher,
      ),
    );
    io.stdout(JSON.stringify(manifest) + "\n");
    return 0;
  } catch {
    io.stderr(
      "Legacy export failed; check source data and environment configuration.\n",
    );
    return 1;
  }
}
if (require.main === module) {
  runExport(process.argv.slice(2), process.env, {
    stdout: (s) => {
      process.stdout.write(s);
    },
    stderr: (s) => {
      process.stderr.write(s);
    },
  }).then((code) => {
    process.exitCode = code;
  });
}
