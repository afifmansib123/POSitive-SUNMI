CREATE TABLE "payment_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"type" varchar(16) NOT NULL,
	"name" varchar(60) NOT NULL,
	"name_bn" varchar(60),
	"enabled" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"fee_rate" integer NOT NULL,
	"fee_returned_on_refund" boolean DEFAULT false NOT NULL,
	"requires_reference" boolean DEFAULT false NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"rev" bigint NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "provider_payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"method_id" uuid NOT NULL,
	"employee_id" uuid,
	"sale_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"status" varchar(12) DEFAULT 'pending' NOT NULL,
	"provider_ref" varchar(80) NOT NULL,
	"display" varchar(600),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"attached_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"method_id" uuid NOT NULL,
	"day" date NOT NULL,
	"source" varchar(10) NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pos_payments" integer NOT NULL,
	"provider_records" integer NOT NULL,
	"matched" integer NOT NULL,
	"pos_gross" bigint NOT NULL,
	"provider_gross" bigint NOT NULL,
	"expected_fee" bigint NOT NULL,
	"actual_fee" bigint NOT NULL,
	"differences" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "method_id" uuid;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "method_name" varchar(60) DEFAULT 'Cash' NOT NULL;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "rounding" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "reference" varchar(80);--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "approval_code" varchar(12);--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "last4" varchar(4);--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "provider_payment_id" uuid;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "fee_rate" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "expected_fee" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "actual_fee" bigint;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "net" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "settled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "reconciliation_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_payments" ADD CONSTRAINT "provider_payments_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_payments" ADD CONSTRAINT "provider_payments_terminal_id_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_payments" ADD CONSTRAINT "provider_payments_method_id_payment_methods_id_fk" FOREIGN KEY ("method_id") REFERENCES "public"."payment_methods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_payments" ADD CONSTRAINT "provider_payments_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_method_id_payment_methods_id_fk" FOREIGN KEY ("method_id") REFERENCES "public"."payment_methods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_created_by_employees_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_methods_shop_name" ON "payment_methods" USING btree ("shop_id",lower("name")) WHERE "payment_methods"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "payment_methods_shop_rev" ON "payment_methods" USING btree ("shop_id","rev","id");--> statement-breakpoint
CREATE INDEX "provider_payments_shop_created" ON "provider_payments" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE INDEX "provider_payments_ref" ON "provider_payments" USING btree ("provider_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "reconciliations_shop_method_day" ON "reconciliations" USING btree ("shop_id","method_id","day");--> statement-breakpoint
CREATE INDEX "sale_payments_method_reference" ON "sale_payments" USING btree ("shop_id","method_id","reference");--> statement-breakpoint
-- Written by hand: what a new shop now starts with, for the shops that already exist.
-- Every shop gets its cash method, stamped with the shop's next catalogue revision ...
INSERT INTO "payment_methods" ("shop_id", "type", "name", "name_bn", "fee_rate", "is_system", "sort_order", "rev")
SELECT "id", 'cash', 'Cash', 'নগদ', 0, true, 1, "catalogue_rev" + 1 FROM "shops";--> statement-breakpoint
UPDATE "shops" SET "catalogue_rev" = "catalogue_rev" + 1;--> statement-breakpoint
-- ... the payments stored so far were all cash: point them at it, and their net is their amount ...
UPDATE "sale_payments" p SET "method_id" = m."id", "net" = p."amount"
FROM "payment_methods" m WHERE m."shop_id" = p."shop_id" AND m."type" = 'cash';--> statement-breakpoint
-- ... and the shop manager gets the two new permissions.
UPDATE "roles" SET "permissions" = "permissions" || '["WEB_PAYMENTS_EDIT", "WEB_RECONCILE"]'::jsonb
WHERE "key" = 'shop_manager' AND NOT "permissions" ? 'WEB_RECONCILE';
