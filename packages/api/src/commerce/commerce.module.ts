import {
  StripeRepository,
  CheckoutAttribution,
  UnattributedCheckout,
} from "../database/stripe.repository";
import { StripeWebhookController } from "./stripe/stripe-webhook.controller";
import { StripeService } from "./stripe/stripe.service";
import { StripeClient } from "./stripe/stripe.client";
import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module";
import { LegacyImportService } from "./legacy-import.service";
import { Configuration } from "../config/configuration";
import { LemonSqueezyBridgeService } from "./lemonsqueezy-bridge.service";
import { LemonSqueezySignatureService } from "./lemonsqueezy-signature.service";
import { LemonSqueezyWebhookController } from "./lemonsqueezy-webhook.controller";

@Module({
  imports: [DatabaseModule],
  controllers: [LemonSqueezyWebhookController, StripeWebhookController],
  providers: [
    StripeClient,
    StripeService,
    StripeRepository,
    { provide: CheckoutAttribution, useClass: UnattributedCheckout },
    LegacyImportService,
    Configuration,
    LemonSqueezyBridgeService,
    LemonSqueezySignatureService,
  ],
  exports: [LegacyImportService],
})
export class CommerceModule {}
