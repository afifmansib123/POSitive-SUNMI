CREATE TABLE "catalogue_pushes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"group_id" uuid NOT NULL,
	"source_shop_id" uuid NOT NULL,
	"target_shop_id" uuid NOT NULL,
	"prices" boolean NOT NULL,
	"status" varchar(8) DEFAULT 'running' NOT NULL,
	"source_rev" bigint NOT NULL,
	"products" integer DEFAULT 0 NOT NULL,
	"handled" integer DEFAULT 0 NOT NULL,
	"created" integer DEFAULT 0 NOT NULL,
	"linked" integer DEFAULT 0 NOT NULL,
	"updated" integer DEFAULT 0 NOT NULL,
	"unchanged" integer DEFAULT 0 NOT NULL,
	"retired" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"categories" integer DEFAULT 0 NOT NULL,
	"fault_count" integer DEFAULT 0 NOT NULL,
	"faults" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" varchar(300),
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN "source_id" uuid;--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "source_id" uuid;--> statement-breakpoint
ALTER TABLE "variants" ADD COLUMN "source_id" uuid;--> statement-breakpoint
ALTER TABLE "catalogue_pushes" ADD CONSTRAINT "catalogue_pushes_source_shop_id_shops_id_fk" FOREIGN KEY ("source_shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_pushes" ADD CONSTRAINT "catalogue_pushes_target_shop_id_shops_id_fk" FOREIGN KEY ("target_shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_pushes" ADD CONSTRAINT "catalogue_pushes_created_by_accounts_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalogue_pushes_target" ON "catalogue_pushes" USING btree ("target_shop_id","created_at");--> statement-breakpoint
CREATE INDEX "catalogue_pushes_group" ON "catalogue_pushes" USING btree ("group_id","created_at");--> statement-breakpoint
CREATE INDEX "products_source" ON "products" USING btree ("shop_id","source_id") WHERE "products"."source_id" is not null;