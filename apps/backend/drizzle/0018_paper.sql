CREATE TABLE "pictures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"use" varchar(20) NOT NULL,
	"name" varchar(120) NOT NULL,
	"content_type" varchar(20) NOT NULL,
	"bytes" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"storage_key" varchar(200) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "receipt_stations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"name" varchar(60) NOT NULL,
	"rules" jsonb NOT NULL,
	CONSTRAINT "receipt_stations_shop_name" UNIQUE("shop_id","name")
);
--> statement-breakpoint
CREATE TABLE "receipt_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shop_id" uuid NOT NULL,
	"document" varchar(20) NOT NULL,
	"paper" integer NOT NULL,
	"logo" boolean NOT NULL,
	"header" varchar(300),
	"footer" varchar(300),
	"hidden" jsonb NOT NULL,
	"foot_picture_id" uuid,
	"foot_qr" varchar(300),
	CONSTRAINT "receipt_templates_one" UNIQUE("shop_id","document","paper")
);
--> statement-breakpoint
ALTER TABLE "terminals" ADD COLUMN "station_id" uuid;--> statement-breakpoint
ALTER TABLE "pictures" ADD CONSTRAINT "pictures_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_stations" ADD CONSTRAINT "receipt_stations_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_templates" ADD CONSTRAINT "receipt_templates_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_templates" ADD CONSTRAINT "receipt_templates_foot_picture_id_pictures_id_fk" FOREIGN KEY ("foot_picture_id") REFERENCES "public"."pictures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pictures_shop" ON "pictures" USING btree ("shop_id","use","sort_order");--> statement-breakpoint
ALTER TABLE "terminals" ADD CONSTRAINT "terminals_station_id_receipt_stations_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."receipt_stations"("id") ON DELETE no action ON UPDATE no action;