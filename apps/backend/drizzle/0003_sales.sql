CREATE TABLE "shift_cash_movements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"type" varchar(8) NOT NULL,
	"amount" bigint NOT NULL,
	"reason" varchar(200) NOT NULL,
	"employee_id" uuid,
	"at" timestamp with time zone NOT NULL,
	"offline" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"opened_by" uuid,
	"opened_at" timestamp with time zone NOT NULL,
	"opening_float" bigint NOT NULL,
	"closed_by" uuid,
	"closed_at" timestamp with time zone,
	"counted_cash" bigint,
	"close_note" varchar(200),
	"offline" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sale_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"line_id" varchar(40) NOT NULL,
	"variant_id" uuid,
	"product_id" uuid,
	"name" varchar(120) NOT NULL,
	"name_bn" varchar(120),
	"variant_name" varchar(60) DEFAULT '' NOT NULL,
	"open" boolean DEFAULT false NOT NULL,
	"pack_barcode_id" uuid,
	"quantity" integer NOT NULL,
	"price" bigint NOT NULL,
	"per" integer NOT NULL,
	"price_changed" boolean NOT NULL,
	"gross" bigint NOT NULL,
	"promotion_id" uuid,
	"promotion_discount" bigint NOT NULL,
	"manual_discount" bigint NOT NULL,
	"order_discount" bigint NOT NULL,
	"amount" bigint NOT NULL,
	"vat_item_id" uuid,
	"vat_rate" integer NOT NULL,
	"sd_rate" integer NOT NULL,
	"exempt" boolean NOT NULL,
	"base" bigint NOT NULL,
	"sd" bigint NOT NULL,
	"vat" bigint NOT NULL,
	"total" bigint NOT NULL,
	"discount_given" jsonb
);
--> statement-breakpoint
CREATE TABLE "sale_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"method" varchar(20) NOT NULL,
	"amount" bigint NOT NULL,
	"tendered" bigint,
	"change" bigint
);
--> statement-breakpoint
CREATE TABLE "sales" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"employee_id" uuid,
	"salesperson_id" uuid,
	"invoice_no" varchar(32) NOT NULL,
	"fiscal_year" varchar(4) NOT NULL,
	"serial" integer NOT NULL,
	"invoice_repeat" boolean DEFAULT false NOT NULL,
	"sold_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"offline" boolean DEFAULT false NOT NULL,
	"price_rev" bigint NOT NULL,
	"engine" integer NOT NULL,
	"prices_include_vat" boolean NOT NULL,
	"status" varchar(12) DEFAULT 'completed' NOT NULL,
	"payment_status" varchar(12) DEFAULT 'paid' NOT NULL,
	"fulfilment_status" varchar(12) DEFAULT 'fulfilled' NOT NULL,
	"gross" bigint NOT NULL,
	"promotion_discount" bigint NOT NULL,
	"manual_discount" bigint NOT NULL,
	"order_discount" bigint NOT NULL,
	"order_promotion_discount" bigint NOT NULL,
	"order_manual_discount" bigint NOT NULL,
	"order_promotion_id" uuid,
	"amount" bigint NOT NULL,
	"base" bigint NOT NULL,
	"sd" bigint NOT NULL,
	"vat" bigint NOT NULL,
	"total" bigint NOT NULL,
	"vat_summary" jsonb NOT NULL,
	"order_discount_given" jsonb,
	"buyer_name" varchar(120),
	"buyer_bin" varchar(13),
	"note" varchar(200),
	"approvals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"flagged" boolean DEFAULT false NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" varchar(200),
	"request_hash" varchar(64) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shift_cash_movements" ADD CONSTRAINT "shift_cash_movements_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_cash_movements" ADD CONSTRAINT "shift_cash_movements_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_cash_movements" ADD CONSTRAINT "shift_cash_movements_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_terminal_id_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_opened_by_employees_id_fk" FOREIGN KEY ("opened_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_closed_by_employees_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_terminal_id_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_salesperson_id_employees_id_fk" FOREIGN KEY ("salesperson_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_reviewed_by_employees_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shift_cash_movements_shift" ON "shift_cash_movements" USING btree ("shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shifts_one_open" ON "shifts" USING btree ("terminal_id") WHERE "shifts"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "shifts_shop_opened" ON "shifts" USING btree ("shop_id","opened_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_lines_sale_no" ON "sale_lines" USING btree ("sale_id","line_no");--> statement-breakpoint
CREATE INDEX "sale_lines_variant" ON "sale_lines" USING btree ("shop_id","variant_id");--> statement-breakpoint
CREATE INDEX "sale_payments_sale" ON "sale_payments" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "sale_payments_shift" ON "sale_payments" USING btree ("shift_id","method");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_shop_invoice" ON "sales" USING btree ("shop_id","invoice_no") WHERE not "sales"."invoice_repeat";--> statement-breakpoint
CREATE INDEX "sales_sequence" ON "sales" USING btree ("terminal_id","fiscal_year","serial");--> statement-breakpoint
CREATE INDEX "sales_shop_sold" ON "sales" USING btree ("shop_id","sold_at");--> statement-breakpoint
CREATE INDEX "sales_shift" ON "sales" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "sales_flagged" ON "sales" USING btree ("shop_id") WHERE "sales"."flagged" and "sales"."reviewed_at" is null;