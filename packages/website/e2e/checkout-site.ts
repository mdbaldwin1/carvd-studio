import { test as base } from "@playwright/test";
import { createServer, get } from "node:http";
import type { AddressInfo } from "node:net";

interface CheckoutSite {
  origin: string;
  hostedURL: string;
  referralToken: string;
  exchanges: unknown[];
  sessions: { body: unknown; cookie?: string; attempt?: string | string[] }[];
}

// WebKit attaches HttpOnly cookies after Playwright's interception point.
// Observe the real same-origin request at a disposable HTTP checkout endpoint.
export const test = base.extend<{ checkoutSite: CheckoutSite }>({
  checkoutSite: async ({ baseURL }, use) => {
    const site: CheckoutSite = {
      origin: "",
      hostedURL: "https://checkout.stripe.com/c/pay/fixture",
      referralToken: "opaque-referral-fixture",
      exchanges: [],
      sessions: [],
    };
    const server = createServer(async (req, res) => {
      const exchange = req.url === "/v1/referrals/exchange";
      if (
        req.method === "POST" &&
        (exchange || req.url === "/v1/checkout/sessions")
      ) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const body: unknown = JSON.parse(
          Buffer.concat(chunks).toString("utf8"),
        );
        res.setHeader("Content-Type", "application/json");
        if (exchange) {
          site.exchanges.push(body);
          res.setHeader(
            "Set-Cookie",
            "carvd_referral=" +
              site.referralToken +
              "; Path=/; HttpOnly; SameSite=Lax",
          );
          res.end(JSON.stringify({ accepted: true }));
        } else {
          site.sessions.push({
            body,
            cookie: req.headers.cookie,
            attempt: req.headers["idempotency-key"],
          });
          res.end(JSON.stringify({ url: site.hostedURL }));
        }
        return;
      }
      // Serve the same compiled website that the other browser tests use.
      const upstream = get(baseURL!, { path: req.url }, (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      });
      upstream.on("error", () => {
        res.writeHead(502);
        res.end();
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    site.origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    try {
      await use(site);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
});
