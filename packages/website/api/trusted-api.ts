import { getVercelOidcToken } from "@vercel/oidc";

export const config = { runtime: "edge" };

const allowedMethods = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;
const allowedMethodSet = new Set<string>(allowedMethods);
const proxyPathParameter = "__carvd_proxy_path";
const hopByHopHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const forbiddenRequestHeaders = new Set([
  ...hopByHopHeaders,
  "content-length",
  "expect",
  "forwarded",
  "host",
  "x-real-ip",
]);

function upstreamOrigin(): string | null {
  const value = process.env.CARVD_API_ORIGIN?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value ? value : null;
  } catch {
    return null;
  }
}

function connectionHeaders(source: Headers) {
  const names = new Set<string>();
  for (const header of ["connection", "proxy-connection"]) {
    for (const name of source.get(header)?.split(",") ?? []) {
      const normalized = name.trim().toLowerCase();
      if (normalized) names.add(normalized);
    }
  }
  return names;
}

function forwardedHeaders(source: Headers, token: string) {
  const headers = new Headers();
  const connectionSpecific = connectionHeaders(source);
  for (const [name, value] of source) {
    const lower = name.toLowerCase();
    if (
      forbiddenRequestHeaders.has(lower) ||
      connectionSpecific.has(lower) ||
      lower.startsWith("x-forwarded-") ||
      lower.startsWith("x-vercel-")
    )
      continue;
    headers.append(name, value);
  }
  headers.set("x-vercel-trusted-oidc-idp-token", token);
  return headers;
}

function responseHeaders(source: Headers) {
  const headers = new Headers();
  const connectionSpecific = connectionHeaders(source);
  for (const [name, value] of source) {
    const lower = name.toLowerCase();
    if (
      hopByHopHeaders.has(lower) ||
      connectionSpecific.has(lower) ||
      lower.startsWith("x-vercel-")
    )
      continue;
    headers.append(name, value);
  }
  return headers;
}

function proxyPath(url: URL): string | null {
  const values = url.searchParams.getAll(proxyPathParameter);
  url.searchParams.delete(proxyPathParameter);
  if (values.length !== 1) return null;
  const value = values[0];
  if (value.startsWith("/") || value.includes("\\")) return null;
  const segments = value.split("/");
  if (
    segments.some((segment) => !segment || segment === "." || segment === "..")
  )
    return null;
  return segments.map((segment) => encodeURIComponent(segment)).join("/");
}

export default async function handler(request: Request): Promise<Response> {
  if (process.env.VERCEL_ENV !== "preview")
    return new Response(null, { status: 404 });

  if (!allowedMethodSet.has(request.method)) {
    return new Response(null, {
      status: 405,
      headers: { Allow: allowedMethods.join(", ") },
    });
  }

  const requestURL = new URL(request.url);
  const path = proxyPath(requestURL);
  if (!path) return new Response(null, { status: 400 });

  const origin = upstreamOrigin();
  if (!origin) return new Response(null, { status: 503 });

  let token: string;
  try {
    token = await getVercelOidcToken();
  } catch {
    return new Response(null, { status: 503 });
  }
  if (!token) return new Response(null, { status: 503 });

  const upstream = new URL(`/v1/${path}`, origin);
  upstream.search = requestURL.search;
  const hasBody = request.method !== "GET" && request.method !== "HEAD";

  try {
    const response = await fetch(upstream.href, {
      method: request.method,
      headers: forwardedHeaders(request.headers, token),
      body: hasBody ? await request.arrayBuffer() : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders(response.headers),
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}
