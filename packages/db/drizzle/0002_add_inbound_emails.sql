CREATE TABLE "inbound_emails" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_message_id" text NOT NULL,
	"from_address" text NOT NULL,
	"to_address" text NOT NULL,
	"subject" text NOT NULL,
	"text_body" text,
	"html_body" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"confirmation_url" text,
	"confirmation_code" text,
	"candidates_extracted" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"received_local_date" date NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"pruned_at" timestamp with time zone,
	CONSTRAINT "inbound_emails_hunt_provider_msg_uq" UNIQUE("hunt_id","provider_message_id"),
	CONSTRAINT "inbound_emails_provider_check" CHECK ("inbound_emails"."provider" IN ('cloudflare', 'resend')),
	CONSTRAINT "inbound_emails_status_check" CHECK ("inbound_emails"."status" IN ('pending', 'processed', 'forwarding_confirmation', 'failed', 'pruned'))
);
--> statement-breakpoint
ALTER TABLE "house_hunts" ADD COLUMN "inbound_alias" text DEFAULT 'hunt-' || substr(md5(gen_random_uuid()::text), 1, 10) NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_emails" ADD CONSTRAINT "inbound_emails_hunt_id_house_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."house_hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbound_emails_hunt_status_received_idx" ON "inbound_emails" USING btree ("hunt_id","status","received_at");--> statement-breakpoint
CREATE INDEX "inbound_emails_hunt_local_date_idx" ON "inbound_emails" USING btree ("hunt_id","received_local_date");--> statement-breakpoint
CREATE INDEX "inbound_emails_prune_idx" ON "inbound_emails" USING btree ("processed_at") WHERE "inbound_emails"."pruned_at" IS NULL;--> statement-breakpoint
ALTER TABLE "house_hunts" ADD CONSTRAINT "house_hunts_inbound_alias_unique" UNIQUE("inbound_alias");--> statement-breakpoint
ALTER TABLE "house_hunts" ADD CONSTRAINT "house_hunts_inbound_alias_check" CHECK ("house_hunts"."inbound_alias" ~ '^hunt-[a-z0-9]{10}$');