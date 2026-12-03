DROP INDEX "customers_shop_phone";--> statement-breakpoint
DROP INDEX "customers_shop_code";--> statement-breakpoint
DROP INDEX "customers_shop_name";--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "group_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "group_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
CREATE INDEX "shops_group" ON "shops" USING btree ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customers_group_phone" ON "customers" USING btree ("group_id","phone") WHERE "customers"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "customers_group_code" ON "customers" USING btree ("group_id","code");--> statement-breakpoint
CREATE INDEX "customers_group_name" ON "customers" USING btree ("group_id",lower("name"));
--> statement-breakpoint
-- Written by hand. The columns above were added with a random value in every row; these put
-- the rows that exist right.
-- A shop's group is the oldest shop of its owner; a shop nobody owns is a group of its own.
UPDATE "shops" s SET "group_id" = coalesce((
  SELECT os."id" FROM "account_shops" mine
  JOIN "account_shops" theirs ON theirs."account_id" = mine."account_id" AND theirs."is_owner"
  JOIN "shops" os ON os."id" = theirs."shop_id"
  WHERE mine."shop_id" = s."id" AND mine."is_owner"
  ORDER BY os."created_at", os."id" LIMIT 1), s."id");
--> statement-breakpoint
-- A customer belongs to the group of the shop that wrote them down. If two shops of one owner
-- both had customers with the same phone or the same code, this stops here, and they must be
-- told apart by hand first: nothing is merged silently.
UPDATE "customers" c SET "group_id" = s."group_id" FROM "shops" s WHERE s."id" = c."shop_id";
--> statement-breakpoint
-- The counter of customer codes is the group's: on its first shop, and not below any code given.
UPDATE "shops" r SET "customer_seq" = (SELECT max(s."customer_seq") FROM "shops" s WHERE s."group_id" = r."id") WHERE r."id" = r."group_id";
