CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"code" varchar(12) NOT NULL,
	"name" varchar(120) NOT NULL,
	"phone" varchar(11) NOT NULL,
	"note" varchar(300),
	"credit_balance" bigint DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "store_credit_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"type" varchar(12) NOT NULL,
	"amount" bigint NOT NULL,
	"balance_after" bigint NOT NULL,
	"sale_id" uuid,
	"refund_id" uuid,
	"employee_id" uuid,
	"account_id" uuid,
	"reason" varchar(200),
	"at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "customer_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "customer_id" uuid;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_credit_entries" ADD CONSTRAINT "store_credit_entries_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_credit_entries" ADD CONSTRAINT "store_credit_entries_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customers_shop_phone" ON "customers" USING btree ("shop_id","phone") WHERE "customers"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "customers_shop_code" ON "customers" USING btree ("shop_id","code");--> statement-breakpoint
CREATE INDEX "customers_shop_name" ON "customers" USING btree ("shop_id",lower("name"));--> statement-breakpoint
CREATE INDEX "store_credit_customer" ON "store_credit_entries" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "store_credit_shop_at" ON "store_credit_entries" USING btree ("shop_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "store_credit_sale" ON "store_credit_entries" USING btree ("sale_id") WHERE "store_credit_entries"."sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "store_credit_refund" ON "store_credit_entries" USING btree ("refund_id") WHERE "store_credit_entries"."refund_id" is not null;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_customer" ON "sales" USING btree ("customer_id","sold_at") WHERE "sales"."customer_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_methods_store_credit" ON "payment_methods" USING btree ("shop_id") WHERE "payment_methods"."type" = 'store_credit' and "payment_methods"."deleted_at" is null;--> statement-breakpoint
-- Written by hand: roles that already exist get the new permissions. The shop manager may do
-- everything; a cashier may add a customer at the till. (Nothing else needs data: no customer
-- exists yet, and a shop adds its store credit method itself, like every method but cash.)
UPDATE "roles" SET "permissions" = "permissions" || '["POS_CUSTOMERS_EDIT", "HANDHELD_CUSTOMERS_EDIT", "WEB_CUSTOMERS_EDIT", "WEB_STORE_CREDIT_ADJUST"]'::jsonb
WHERE "key" = 'shop_manager' AND NOT "permissions" ? 'WEB_STORE_CREDIT_ADJUST';
--> statement-breakpoint
UPDATE "roles" SET "permissions" = "permissions" || '["POS_CUSTOMERS_EDIT", "HANDHELD_CUSTOMERS_EDIT"]'::jsonb
WHERE "key" = 'cashier' AND NOT "permissions" ? 'POS_CUSTOMERS_EDIT';
