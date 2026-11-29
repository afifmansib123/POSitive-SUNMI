CREATE TABLE "units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"name" varchar(30) NOT NULL,
	"name_bn" varchar(30),
	"symbol" varchar(10) NOT NULL,
	"allows_decimal" boolean DEFAULT false NOT NULL,
	"grams_per_unit" integer,
	"rev" bigint NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"name" varchar(60) NOT NULL,
	"name_bn" varchar(60),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"rev" bigint NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "barcodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"code" varchar(14) NOT NULL,
	"quantity" integer DEFAULT 1000 NOT NULL,
	"pack_price" bigint,
	"rev" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"name" varchar(120) NOT NULL,
	"name_bn" varchar(120),
	"price_method" varchar(8) DEFAULT 'piece' NOT NULL,
	"brand" varchar(60),
	"supplier_item_code" varchar(40),
	"short_code" varchar(12),
	"image_url" varchar(300),
	"status" varchar(10) DEFAULT 'on_sale' NOT NULL,
	"source_id" uuid,
	"rev" bigint NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"name" varchar(60) DEFAULT '' NOT NULL,
	"price" bigint NOT NULL,
	"cost" bigint,
	"is_default" boolean DEFAULT false NOT NULL,
	"status" varchar(10) DEFAULT 'on_sale' NOT NULL,
	"rev" bigint NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "catalogue_rev" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "barcode_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barcodes" ADD CONSTRAINT "barcodes_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barcodes" ADD CONSTRAINT "barcodes_variant_id_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."variants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variants" ADD CONSTRAINT "variants_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variants" ADD CONSTRAINT "variants_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "units_shop_name" ON "units" USING btree ("shop_id",lower("name")) WHERE "units"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "units_shop_rev" ON "units" USING btree ("shop_id","rev","id");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_shop_name" ON "categories" USING btree ("shop_id",lower("name")) WHERE "categories"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "categories_shop_rev" ON "categories" USING btree ("shop_id","rev","id");--> statement-breakpoint
CREATE UNIQUE INDEX "barcodes_shop_code" ON "barcodes" USING btree ("shop_id","code") WHERE "barcodes"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "barcodes_shop_rev" ON "barcodes" USING btree ("shop_id","rev","id");--> statement-breakpoint
CREATE INDEX "barcodes_variant" ON "barcodes" USING btree ("variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "products_shop_short_code" ON "products" USING btree ("shop_id",upper("short_code")) WHERE "products"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "products_shop_rev" ON "products" USING btree ("shop_id","rev","id");--> statement-breakpoint
CREATE INDEX "products_shop_category" ON "products" USING btree ("shop_id","category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "variants_one_default" ON "variants" USING btree ("product_id") WHERE "variants"."is_default" and "variants"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "variants_shop_rev" ON "variants" USING btree ("shop_id","rev","id");--> statement-breakpoint
CREATE INDEX "variants_product" ON "variants" USING btree ("product_id");