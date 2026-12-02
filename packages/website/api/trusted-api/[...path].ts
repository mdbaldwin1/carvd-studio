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
const requestPrefix = "/api/trusted-api/";
const forbiddenRequestHeaders = new Set([
  "connection",
  "content-length",
  "expect",
  "forwarded",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
  "x-real-ip",
]);
const forbiddenResponseHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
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

function forwardedHeaders(source: Headers, token: string) {
  const headers = new Headers();
  for (const [name, value] of source) {
    const lower = name.toLowerCase();
    if (forbiddenRequestHeaders.has(lower) || lower.startsWith("x-vercel-"))
      continue;
    headers.append(name, value);
  }
  headers.set("x-vercel-trusted-oidc-idp-token", token);
  return headers;
}

function responseHeaders(source: Headers) {
  const headers = new Headers();
  for (const [name, value] of source) {
    const lower = name.toLowerCase();
    if (forbiddenResponseHeaders.has(lower) || lower.startsWith("x-vercel-"))
      continue;
    headers.append(name, value);
  }
  return headers;
}

export default async function handler(request: Request): Promise<Response> {
  if (!allowedMethodSet.has(request.method)) {
    return new Response(null, {
      status: 405,
      headers: { Allow: allowedMethods.join(", ") },
    });
  }

  const requestURL = new URL(request.url);
  if (!requestURL.pathname.startsWith(requestPrefix))
    return new Response(null, { status: 404 });
  const path = requestURL.pathname.slice(requestPrefix.length);
  if (!path) return new Response(null, { status: 404 });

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
