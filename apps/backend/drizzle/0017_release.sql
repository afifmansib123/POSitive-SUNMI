CREATE TABLE "terminal_errors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"app_version" varchar(20),
	"at" timestamp with time zone NOT NULL,
	"fatal" boolean DEFAULT false NOT NULL,
	"message" varchar(500) NOT NULL,
	"stack" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "terminals" ADD COLUMN "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "terminals" ADD COLUMN "waiting" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "terminals" ADD COLUMN "waiting_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "terminals" ADD COLUMN "activated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "terminals" ADD COLUMN "token_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "terminals" ADD COLUMN "device_account_id" uuid;--> statement-breakpoint
ALTER TABLE "terminal_errors" ADD CONSTRAINT "terminal_errors_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_errors" ADD CONSTRAINT "terminal_errors_terminal_id_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "terminal_errors_terminal" ON "terminal_errors" USING btree ("terminal_id","at");--> statement-breakpoint
ALTER TABLE "terminals" ADD CONSTRAINT "terminals_device_account_id_accounts_id_fk" FOREIGN KEY ("device_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;