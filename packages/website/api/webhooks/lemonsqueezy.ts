import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const config = { runtime: "nodejs" };

interface WebhookConfig {
  webhookSecret: string;
  posthogProjectKey: string;
  posthogHost: string;
  analyticsIdSalt: string;
}

type NodeWebhookRequest = AsyncIterable<unknown> & {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
};

type WebhookRequest = Request | NodeWebhookRequest;

type NodeWebhookResponse = {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(body?: Buffer): void;
};

function getAnalyticsConfig(): WebhookConfig | null {
  const webhookSecret = process.env.LEMON_SQUEEZY_WEBHOOK_SECRET?.trim();
  const posthogProjectKey = process.env.POSTHOG_PROJECT_KEY?.trim();
  const posthogHost = process.env.POSTHOG_HOST?.trim();
  const analyticsIdSalt = process.env.ANALYTICS_ID_SALT?.trim();

  if (!webhookSecret || !posthogProjectKey || !posthogHost || !analyticsIdSalt)
    return null;
  return { webhookSecret, posthogProjectKey, posthogHost, analyticsIdSalt };
}

function deterministicUuid(value: string): string {
  const bytes = createHash("sha256").update(value).digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function hasValidSignature(
  rawBody: Buffer,
  suppliedSignature: string | null,
  secret: string,
): boolean {
  if (!suppliedSignature) return false;

  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const supplied = Buffer.from(suppliedSignature, "utf8");
  const computed = Buffer.from(expected, "utf8");
  return (
    supplied.length === computed.length && timingSafeEqual(supplied, computed)
  );
}

function getHeader(request: WebhookRequest, name: string): string | null {
  if (request.headers instanceof Headers) return request.headers.get(name);

  const value = request.headers[name.toLowerCase()];
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

async function readRawBody(request: WebhookRequest): Promise<Buffer> {
  if ("arrayBuffer" in request && typeof request.arrayBuffer === "function") {
    const body = Buffer.from(await request.arrayBuffer());
    if (body.length > 16 * 1024) throw new RangeError("Webhook body too large");
    return body;
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as NodeWebhookRequest) {
    if (typeof chunk === "string") chunks.push(Buffer.from(chunk));
    else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
    else throw new TypeError("Unsupported webhook request body chunk");
    size += chunks[chunks.length - 1].length;
    if (size > 16 * 1024) throw new RangeError("Webhook body too large");
  }
  return Buffer.concat(chunks);
}

function isOrderCreated(payload: unknown): payload is {
  meta: { event_name: "order_created"; test_mode?: unknown };
  data: {
    id: string | number;
    attributes: { currency: string; total: number };
  };
} {
  if (!payload || typeof payload !== "object") return false;
  const value = payload as {
    meta?: { event_name?: unknown; test_mode?: unknown };
    data?: {
      id?: unknown;
      attributes?: { currency?: unknown; total?: unknown };
    };
  };
  const data = value.data;
  const attributes = data?.attributes;
  return (
    value.meta?.event_name === "order_created" &&
    (typeof data?.id === "string"
      ? data.id.trim().length > 0
      : typeof data?.id === "number" && Number.isFinite(data.id)) &&
    typeof attributes?.currency === "string" &&
    attributes.currency.trim().length > 0 &&
    typeof attributes?.total === "number" &&
    Number.isFinite(attributes.total) &&
    Number.isInteger(attributes.total) &&
    attributes.total >= 0 &&
    (value.meta.test_mode === undefined ||
      typeof value.meta.test_mode === "boolean")
  );
}

/** order_created only feeds purchase analytics; licensing events are forwarded
 * independently to the Carvd API, which authenticates the original bytes again. */
async function handleWebhook(request: WebhookRequest): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  const webhookSecret = process.env.LEMON_SQUEEZY_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) return new Response(null, { status: 503 });

  let rawBody: Buffer;
  try {
    rawBody = await readRawBody(request);
  } catch {
    return new Response(null, { status: 413 });
  }
  if (
    !hasValidSignature(
      rawBody,
      getHeader(request, "X-Signature"),
      webhookSecret,
    )
  ) {
    return new Response(null, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return new Response(null, { status: 400 });
  }

  const meta = (payload as { meta?: unknown })?.meta;
  if (
    !meta ||
    typeof meta !== "object" ||
    typeof (meta as { event_name?: unknown }).event_name !== "string"
  ) {
    return new Response(null, { status: 400 });
  }
  const eventName = (meta as { event_name: string }).event_name;
  if (
    ["license_key_created", "license_key_updated", "order_refunded"].includes(
      eventName,
    )
  ) {
    let url: URL;
    try {
      url = new URL(process.env.LICENSE_API_WEBHOOK_URL ?? "");
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== "/v1/webhooks/lemonsqueezy"
      )
        return new Response(null, { status: 503 });
    } catch {
      return new Response(null, { status: 503 });
    }
    try {
      const response = await fetch(url.href, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Signature": getHeader(request, "X-Signature")!,
        },
        body: new Uint8Array(rawBody),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return new Response(null, { status: 502 });
    } catch {
      return new Response(null, { status: 502 });
    }
    // Lemon Squeezy requires exactly 200 to acknowledge a delivery.
    return new Response(null, { status: 200 });
  }
  if (eventName !== "order_created") return new Response(null, { status: 200 });
  if (!isOrderCreated(payload)) return new Response(null, { status: 400 });
  const config = getAnalyticsConfig();
  if (!config) return new Response(null, { status: 503 });

  const event = {
    event: "purchase_completed",
    uuid: deterministicUuid(
      `lemonsqueezy:order_created:${payload.data.id}:${config.analyticsIdSalt}`,
    ),
    distinct_id: deterministicUuid(
      `purchase:${payload.data.id}:${config.analyticsIdSalt}`,
    ),
    properties: {
      product: "desktop_license",
      currency: payload.data.attributes.currency.trim(),
      value_cents: payload.data.attributes.total,
      test_mode: Boolean(payload.meta.test_mode),
    },
  };

  try {
    const response = await fetch(
      `${config.posthogHost.replace(/\/$/, "")}/capture/`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: config.posthogProjectKey, ...event }),
      },
    );
    if (!response.ok) return new Response(null, { status: 502 });
  } catch {
    return new Response(null, { status: 502 });
  }

  return new Response(null, { status: 200 });
}

function handler(request: WebhookRequest): Promise<Response>;
function handler(
  request: NodeWebhookRequest,
  response: NodeWebhookResponse,
): Promise<void>;
async function handler(
  request: WebhookRequest,
  response?: NodeWebhookResponse,
): Promise<Response | void> {
  const result = await handleWebhook(request);
  if (!response) return result;

  response.statusCode = result.status;
  result.headers.forEach((value, name) => response.setHeader(name, value));
  const body = Buffer.from(await result.arrayBuffer());
  response.end(body.length > 0 ? body : undefined);
}

export default handler;
