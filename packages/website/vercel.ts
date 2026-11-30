// Set separately for each deployment so previews use their isolated API.
const upstream = process.env.CARVD_API_ORIGIN;
if (
  upstream &&
  (new URL(upstream).origin !== upstream ||
    new URL(upstream).protocol !== "https:")
) {
  throw new Error("CARVD_API_ORIGIN must be an HTTPS origin");
}
const protectedHeaders = ["admin", "affiliate", "sign-in"].map((name) => ({
  source: "/" + name + "/:path*",
  headers: [
    { key: "Referrer-Policy", value: "no-referrer" },
    { key: "Cache-Control", value: "no-store" },
    { key: "X-Robots-Tag", value: "noindex, nofollow" },
    {
      key: "Content-Security-Policy",
      value:
        "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    },
  ],
}));
export const config = {
  git: {
    deploymentEnabled: {
      main: true,
      "*": false,
    },
  },
  ignoreCommand:
    "if [ -f packages/website/scripts/vercel-ignore.sh ]; then bash packages/website/scripts/vercel-ignore.sh; else bash scripts/vercel-ignore.sh; fi",
  functions: {
    "api/webhooks/lemonsqueezy.ts": {
      maxDuration: 10,
    },
  },
  headers: [
    {
      source: "/assets/(.*)",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=31536000, immutable",
        },
      ],
    },
    {
      source: "/(.*)",
      headers: [
        {
          key: "X-Content-Type-Options",
          value: "nosniff",
        },
        {
          key: "X-Frame-Options",
          value: "DENY",
        },
        {
          key: "Referrer-Policy",
          value: "strict-origin-when-cross-origin",
        },
      ],
    },
    ...protectedHeaders,
  ],
  rewrites: [
    ...(upstream
      ? [{ source: "/v1/:path*", destination: upstream + "/v1/:path*" }]
      : []),
    {
      source: "/api/(.*)",
      destination: "/api/$1",
    },
    {
      source: "/((?!v1(?:/|$)).*)",
      destination: "/index.html",
    },
  ],
};
