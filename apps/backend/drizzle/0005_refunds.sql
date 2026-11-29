CREATE TABLE "refund_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"refund_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"sale_line_id" uuid,
	"line_no" integer NOT NULL,
	"line_id" varchar(40) NOT NULL,
	"quantity" integer NOT NULL,
	"stock" varchar(10) DEFAULT 'restock' NOT NULL,
	"amounts" jsonb NOT NULL,
	"vat" bigint NOT NULL,
	"total" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refund_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"refund_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"method_id" uuid,
	"method" varchar(20) NOT NULL,
	"method_name" varchar(60) NOT NULL,
	"amount" bigint NOT NULL,
	"rounding" integer DEFAULT 0 NOT NULL,
	"reference" varchar(80),
	"original_payment_id" uuid,
	"status" varchar(10) DEFAULT 'done' NOT NULL,
	"provider_refund_ref" varchar(100),
	"attempts" integer DEFAULT 0 NOT NULL,
	"fee_returned" bigint DEFAULT 0 NOT NULL,
	"exchange_sale_id" uuid,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"employee_id" uuid,
	"sale_id" uuid NOT NULL,
	"kind" varchar(12) DEFAULT 'refund' NOT NULL,
	"credit_note_no" varchar(34) NOT NULL,
	"fiscal_year" varchar(4) NOT NULL,
	"serial" integer NOT NULL,
	"number_repeat" boolean DEFAULT false NOT NULL,
	"refunded_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"offline" boolean DEFAULT false NOT NULL,
	"reason" varchar(200) NOT NULL,
	"amount" bigint NOT NULL,
	"base" bigint NOT NULL,
	"sd" bigint NOT NULL,
	"vat" bigint NOT NULL,
	"total" bigint NOT NULL,
	"approvals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"flagged" boolean DEFAULT false NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" varchar(200),
	"request_hash" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voids" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"employee_id" uuid,
	"invoice_no" varchar(32) NOT NULL,
	"fiscal_year" varchar(4) NOT NULL,
	"serial" integer NOT NULL,
	"reason" varchar(200) NOT NULL,
	"total" bigint DEFAULT 0 NOT NULL,
	"voided_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"offline" boolean DEFAULT false NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "refund_lines" ADD CONSTRAINT "refund_lines_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_lines" ADD CONSTRAINT "refund_lines_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_lines" ADD CONSTRAINT "refund_lines_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_lines" ADD CONSTRAINT "refund_lines_sale_line_id_sale_lines_id_fk" FOREIGN KEY ("sale_line_id") REFERENCES "public"."sale_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_payments" ADD CONSTRAINT "refund_payments_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_payments" ADD CONSTRAINT "refund_payments_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_payments" ADD CONSTRAINT "refund_payments_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_terminal_id_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_reviewed_by_employees_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voids" ADD CONSTRAINT "voids_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voids" ADD CONSTRAINT "voids_terminal_id_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voids" ADD CONSTRAINT "voids_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "refund_lines_refund" ON "refund_lines" USING btree ("refund_id");--> statement-breakpoint
CREATE INDEX "refund_lines_sale_line" ON "refund_lines" USING btree ("sale_line_id");--> statement-breakpoint
CREATE INDEX "refund_payments_refund" ON "refund_payments" USING btree ("refund_id");--> statement-breakpoint
CREATE INDEX "refund_payments_shift" ON "refund_payments" USING btree ("shift_id","method");--> statement-breakpoint
CREATE INDEX "refund_payments_original" ON "refund_payments" USING btree ("original_payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_shop_number" ON "refunds" USING btree ("shop_id","credit_note_no") WHERE not "refunds"."number_repeat";--> statement-breakpoint
CREATE INDEX "refunds_sequence" ON "refunds" USING btree ("terminal_id","fiscal_year","serial");--> statement-breakpoint
CREATE INDEX "refunds_sale" ON "refunds" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "refunds_shift" ON "refunds" USING btree ("shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "voids_shop_invoice" ON "voids" USING btree ("shop_id","invoice_no");--> statement-breakpoint
CREATE INDEX "voids_sequence" ON "voids" USING btree ("terminal_id","fiscal_year","serial");