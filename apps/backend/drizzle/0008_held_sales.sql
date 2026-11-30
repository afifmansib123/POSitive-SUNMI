CREATE TABLE "held_sales" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"held_by" uuid,
	"name" varchar(60) NOT NULL,
	"basket" jsonb NOT NULL,
	"lines" integer NOT NULL,
	"total" bigint NOT NULL,
	"held_at" timestamp with time zone NOT NULL,
	"taken_by_terminal_id" uuid,
	"taken_by" uuid,
	"taken_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "held_sales" ADD CONSTRAINT "held_sales_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_sales" ADD CONSTRAINT "held_sales_terminal_id_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_sales" ADD CONSTRAINT "held_sales_held_by_employees_id_fk" FOREIGN KEY ("held_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_sales" ADD CONSTRAINT "held_sales_taken_by_terminal_id_terminals_id_fk" FOREIGN KEY ("taken_by_terminal_id") REFERENCES "public"."terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_sales" ADD CONSTRAINT "held_sales_taken_by_employees_id_fk" FOREIGN KEY ("taken_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "held_sales_waiting" ON "held_sales" USING btree ("shop_id","held_at") WHERE "held_sales"."taken_at" is null;