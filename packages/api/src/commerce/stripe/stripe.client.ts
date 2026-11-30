import {
  BadRequestException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import Stripe from "stripe";
import { Configuration } from "../../config/configuration";

@Injectable()
export class StripeClient {
  private sdk?: Stripe;
  constructor(@Inject(Configuration) private readonly config: Configuration) {}
  private get api() {
    return (this.sdk ??= new Stripe(this.config.stripeApiKey, {
      timeout: 8000,
      maxNetworkRetries: 1,
    }));
  }
  verify(raw: Buffer, signature: string) {
    const secret = this.config.stripeWebhookSecret;
    try {
      return Stripe.webhooks.constructEvent(raw, signature, secret);
    } catch (error) {
      if (error instanceof SyntaxError) throw new BadRequestException();
      throw new UnauthorizedException();
    }
  }
  async createSession(
    params: Stripe.Checkout.SessionCreateParams,
    idempotencyKey: string,
  ): Promise<Stripe.Checkout.Session> {
    return this.api.checkout.sessions.create(params, { idempotencyKey });
  }
  async readSession(id: string): Promise<Stripe.Checkout.Session> {
    return this.api.checkout.sessions.retrieve(id, {
      expand: ["line_items", "payment_intent"],
    });
  }
  async isCarvdPayment(id: string) {
    const payment = await this.api.paymentIntents.retrieve(id);
    return Boolean(payment.metadata?.purchaseIntentId);
  }
  async sessionForPayment(
    payment: string,
  ): Promise<Stripe.Checkout.Session | undefined> {
    const found = await this.api.checkout.sessions.list({
      payment_intent: payment,
      limit: 1,
    });
    const session = found.data[0];
    return session && this.readSession(session.id);
  }
}
