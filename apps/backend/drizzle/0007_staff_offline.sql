ALTER TABLE "employees" ADD COLUMN "pin_salt" varchar(32);--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "pin_verifier" varchar(64);