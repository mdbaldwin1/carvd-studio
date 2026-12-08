CREATE TABLE "customer_secrets" (
	"customer_id" uuid PRIMARY KEY NOT NULL,
	"key_version" text NOT NULL,
	"nonce" text NOT NULL,
	"auth_tag" text NOT NULL,
	"ciphertext" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "license_secrets" (
	"license_id" uuid PRIMARY KEY NOT NULL,
	"key_version" text NOT NULL,
	"nonce" text NOT NULL,
	"auth_tag" text NOT NULL,
	"ciphertext" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customer_secrets" ADD CONSTRAINT "customer_secrets_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_secrets" ADD CONSTRAINT "license_secrets_license_id_licenses_id_fk" FOREIGN KEY ("license_id") REFERENCES "public"."licenses"("id") ON DELETE cascade ON UPDATE no action;