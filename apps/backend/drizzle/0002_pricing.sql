CREATE TABLE "vat_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"key" varchar(32) NOT NULL,
	"name" varchar(60) NOT NULL,
	"name_bn" varchar(60),
	"rate" integer NOT NULL,
	"sd_rate" integer DEFAULT 0 NOT NULL,
	"exempt" boolean DEFAULT false NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"rev" bigint NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "promotion_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"promotion_id" uuid NOT NULL,
	"variant_id" uuid,
	"product_id" uuid,
	"category_id" uuid,
	"price" bigint,
	"rev" bigint NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "promotions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"type" varchar(20) NOT NULL,
	"name" varchar(80) NOT NULL,
	"percent" integer,
	"priority" integer DEFAULT 100 NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"rev" bigint NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "vat_item_id" uuid;--> statement-breakpoint
ALTER TABLE "vat_items" ADD CONSTRAINT "vat_items_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_items" ADD CONSTRAINT "promotion_items_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_items" ADD CONSTRAINT "promotion_items_promotion_id_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_items" ADD CONSTRAINT "promotion_items_variant_id_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."variants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_items" ADD CONSTRAINT "promotion_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_items" ADD CONSTRAINT "promotion_items_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vat_items_shop_key" ON "vat_items" USING btree ("shop_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "vat_items_shop_name" ON "vat_items" USING btree ("shop_id",lower("name")) WHERE "vat_items"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "vat_items_shop_rev" ON "vat_items" USING btree ("shop_id","rev","id");--> statement-breakpoint
CREATE INDEX "promotion_items_shop_rev" ON "promotion_items" USING btree ("shop_id","rev","id");--> statement-breakpoint
CREATE INDEX "promotion_items_promotion" ON "promotion_items" USING btree ("promotion_id");--> statement-breakpoint
CREATE INDEX "promotion_items_variant" ON "promotion_items" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX "promotion_items_product" ON "promotion_items" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "promotion_items_category" ON "promotion_items" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "promotions_shop_rev" ON "promotions" USING btree ("shop_id","rev","id");--> statement-breakpoint
CREATE INDEX "promotions_shop_dates" ON "promotions" USING btree ("shop_id","starts_at","ends_at");--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_vat_item_id_vat_items_id_fk" FOREIGN KEY ("vat_item_id") REFERENCES "public"."vat_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Written by hand: shops that already exist get what a new shop now starts with.
-- The three built-in VAT items, stamped with the shop's next catalogue revision ...
INSERT INTO "vat_items" ("shop_id", "key", "name", "name_bn", "rate", "exempt", "is_system", "rev")
SELECT s."id", v."key", v."name", v."name_bn", v."rate", v."exempt", true, s."catalogue_rev" + 1
FROM "shops" s
CROSS JOIN (VALUES
	('standard', 'Standard 15%', 'স্ট্যান্ডার্ড ১৫%', 1500, false),
	('trading_stage', 'Trading stage 7.5%', 'ব্যবসায়ী পর্যায় ৭.৫%', 750, false),
	('exempt', 'Exempt', 'অব্যাহতিপ্রাপ্ত', 0, true)
) AS v("key", "name", "name_bn", "rate", "exempt");--> statement-breakpoint
UPDATE "shops" SET "catalogue_rev" = "catalogue_rev" + 1;--> statement-breakpoint
-- ... and the shop manager gets the two new permissions.
UPDATE "roles" SET "permissions" = "permissions" || '["WEB_PROMOTIONS_EDIT", "WEB_TAX_EDIT"]'::jsonb
WHERE "key" = 'shop_manager' AND NOT "permissions" ? 'WEB_TAX_EDIT';
