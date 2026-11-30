import { Configuration } from "../../config/configuration";
import { createHmac, randomUUID } from "node:crypto";
import request from "supertest";
import { beforeAll, afterAll, it, expect, vi } from "vitest";
import { createApp } from "../../main";
let app: Awaited<ReturnType<typeof createApp>>;
const secret = "test-only-signature";
function post(raw: string, signed = raw, age = 0) {
  const t = Math.floor(Date.now() / 1000) - age;
  const sig = createHmac("sha256", secret)
    .update(t + "." + signed)
    .digest("hex");
  return request(app.getHttpServer())
    .post("/v1/webhooks/stripe")
    .set("Content-Type", "application/json")
    .set("Stripe-Signature", `t=${t},v1=${sig}`)
    .send(raw);
}
beforeAll(async () => {
  vi.stubEnv("CARVD_DEPLOYMENT_ENV", "test");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  app = await createApp();
  await app.init();
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
});
it("authenticates exact bytes before parsing and rejects stale signatures", async () => {
  await post("private broken body", "other").expect(401);
  await post("{", "{").expect(400);
  const raw = JSON.stringify(
    {
      object: "event",
      id: "evt_fixture",
      livemode: false,
      type: "irrelevant",
      data: { object: {} },
    },
    null,
    2,
  );
  await post(raw, JSON.stringify(JSON.parse(raw))).expect(401);
  await post(raw, raw, 600).expect(401);
  await post(raw).expect(200, { received: true });
  await post("x".repeat(1024 * 1024 + 1)).expect(413);
});
it("accepts multi-byte Stripe evidence up to one MiB while retaining ordinary and Lemon limits", async () => {
  const raw = JSON.stringify({
    id: "evt_envelope",
    object: "event",
    type: "irrelevant",
    livemode: false,
    data: { object: { evidence: { uncategorized_text: "🌲".repeat(150000) } } },
  });
  await post(raw).expect(200, { received: true });
  for (const path of [
    "webhooks/lemonsqueezy",
    "webhooks/stripe/nested",
    "checkout/sessions",
  ]) {
    await request(app.getHttpServer())
      .post("/v1/" + path)
      .set("Content-Type", "application/json")
      .send(" ".repeat(16385))
      .expect(413);
  }
  const stream = request(app.getHttpServer())
    .post("/v1/webhooks/stripe")
    .set("Content-Type", "application/json");
  stream.write(" ".repeat(1024 * 1024));
  stream.write(" ");
  const result = await new Promise<number>((resolve, reject) =>
    stream.end((err, res) => (err ? reject(err) : resolve(res.status))),
  );
  expect(result).toBe(413);
});
it("rejects client prices, raw referral identities and unmapped offerings", async () => {
  for (const body of [
    { offering: "other" },
    { offering: "desktop-v1-perpetual", amount: 1 },
    { offering: "desktop-v1-perpetual", price: "price_fake" },
    { offering: "desktop-v1-perpetual", affiliateId: "affiliate" },
    { offering: "desktop-v1-perpetual", product: "fake" },
    { offering: "desktop-v1-perpetual", referralToken: ["fake"] },
  ]) {
    await request(app.getHttpServer())
      .post("/v1/checkout/sessions")
      .set("Idempotency-Key", randomUUID())
      .send(body)
      .expect(400);
  }
});
it("rejects live credentials in preview before creating a provider session", async () => {
  const config = new Configuration();
  vi.stubEnv("CARVD_DEPLOYMENT_ENV", "preview");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_fixture");
  expect(() => config.stripeApiKey).toThrow();
  vi.stubEnv("STRIPE_SECRET_KEY", "rk_test_fixture");
  expect(config.stripeApiKey).toBe("rk_test_fixture");
  vi.stubEnv("CARVD_DEPLOYMENT_ENV", "production");
  expect(() => config.stripeApiKey).toThrow();
});
