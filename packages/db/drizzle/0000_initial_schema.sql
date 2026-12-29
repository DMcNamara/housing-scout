CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "house_hunt_allowed_emails" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"digest_subscribed" boolean DEFAULT true NOT NULL,
	"invited_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "house_hunt_allowed_emails_hunt_email_uq" UNIQUE("hunt_id","email"),
	CONSTRAINT "house_hunt_allowed_emails_role_check" CHECK ("house_hunt_allowed_emails"."role" IN ('editor', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "house_hunt_members" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"digest_subscribed" boolean DEFAULT true NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "house_hunt_members_hunt_user_uq" UNIQUE("hunt_id","user_id"),
	CONSTRAINT "house_hunt_members_role_check" CHECK ("house_hunt_members"."role" IN ('owner', 'editor', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "house_hunts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"structured_criteria" jsonb NOT NULL,
	"preferences_doc" jsonb NOT NULL,
	"rendered_prompt" text NOT NULL,
	"timezone" text DEFAULT 'America/New_York' NOT NULL,
	"digest_time_local" text DEFAULT '08:00' NOT NULL,
	"last_digest_sent_local_date" date,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "house_hunts_digest_time_local_check" CHECK ("house_hunts"."digest_time_local" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
--> statement-breakpoint
CREATE TABLE "hud_income_limits" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hud_area_entity_id" text NOT NULL,
	"area_name" text NOT NULL,
	"state" text NOT NULL,
	"counties_or_municipalities" jsonb NOT NULL,
	"fiscal_year" integer NOT NULL,
	"program" text NOT NULL,
	"household_size" integer NOT NULL,
	"median_family_income_usd" integer NOT NULL,
	"limits_by_ami_percent" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hud_income_limits_area_fy_prog_size_uq" UNIQUE("hud_area_entity_id","fiscal_year","program","household_size"),
	CONSTRAINT "hud_income_limits_household_size_check" CHECK ("hud_income_limits"."household_size" >= 1 AND "hud_income_limits"."household_size" <= 8),
	CONSTRAINT "hud_income_limits_program_check" CHECK ("hud_income_limits"."program" IN ('section_8', 'mtsp_lihtc'))
);
--> statement-breakpoint
CREATE TABLE "ingestion_sources" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"adapter_type" text NOT NULL,
	"label" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_status" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingestion_sources_adapter_type_check" CHECK ("ingestion_sources"."adapter_type" IN ('inbound_email', 'lihp', 'nys_housing', 'nyc_housing_connect', 'housing_navigator_ma', 'manual')),
	CONSTRAINT "ingestion_sources_last_status_check" CHECK ("ingestion_sources"."last_status" IN ('ok', 'partial', 'error'))
);
--> statement-breakpoint
CREATE TABLE "listing_feedback" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"listing_id" uuid NOT NULL,
	"user_id" text,
	"rating" text,
	"report_flag" text,
	"comment_text" text,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_feedback_rating_or_flag_check" CHECK ("listing_feedback"."rating" IS NOT NULL OR "listing_feedback"."report_flag" IS NOT NULL),
	CONSTRAINT "listing_feedback_rating_check" CHECK ("listing_feedback"."rating" IN ('interested', 'maybe', 'not_a_fit')),
	CONSTRAINT "listing_feedback_report_flag_check" CHECK ("listing_feedback"."report_flag" IN ('listing_gone', 'bad_data', 'scam_suspected')),
	CONSTRAINT "listing_feedback_source_check" CHECK ("listing_feedback"."source" IN ('web', 'email_link'))
);
--> statement-breakpoint
CREATE TABLE "listings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"seen_listing_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"url" text,
	"alternate_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"title" text NOT NULL,
	"address" text,
	"municipality" text,
	"state" text,
	"postal_code" text,
	"raw_text" text NOT NULL,
	"extracted_features" jsonb NOT NULL,
	"judge_score" integer NOT NULL,
	"judge_tier" text NOT NULL,
	"judge_summary" text NOT NULL,
	"judge_pros" jsonb NOT NULL,
	"judge_cons" jsonb NOT NULL,
	"verify_with_landlord" jsonb NOT NULL,
	"application_status" text DEFAULT 'new' NOT NULL,
	"application_deadline" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listings_hunt_seen_listing_uq" UNIQUE("hunt_id","seen_listing_id"),
	CONSTRAINT "listings_judge_score_check" CHECK ("listings"."judge_score" >= 0 AND "listings"."judge_score" <= 100),
	CONSTRAINT "listings_source_type_check" CHECK ("listings"."source_type" IN ('inbound_email', 'lihp', 'nys_housing', 'nyc_housing_connect', 'housing_navigator_ma', 'manual')),
	CONSTRAINT "listings_judge_tier_check" CHECK ("listings"."judge_tier" IN ('strong', 'possible', 'weak')),
	CONSTRAINT "listings_application_status_check" CHECK ("listings"."application_status" IN ('new', 'interested', 'reviewing', 'applied', 'waitlisted', 'passed', 'unavailable'))
);
--> statement-breakpoint
CREATE TABLE "pipeline_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"stats" jsonb NOT NULL,
	"token_usage" jsonb NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "pipeline_runs_trigger_check" CHECK ("pipeline_runs"."trigger" IN ('scheduled', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "seen_listings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"canonical_address_hash" text,
	"content_hash" text NOT NULL,
	"disposition" text NOT NULL,
	"reject_reason" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seen_listings_hunt_source_external_uq" UNIQUE("hunt_id","source_id","external_id"),
	CONSTRAINT "seen_listings_disposition_check" CHECK ("seen_listings"."disposition" IN ('matched', 'rejected_hard_filter', 'rejected_judge', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_hunt_allowed_emails" ADD CONSTRAINT "house_hunt_allowed_emails_hunt_id_house_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."house_hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_hunt_allowed_emails" ADD CONSTRAINT "house_hunt_allowed_emails_invited_by_user_id_users_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_hunt_members" ADD CONSTRAINT "house_hunt_members_hunt_id_house_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."house_hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_hunt_members" ADD CONSTRAINT "house_hunt_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "house_hunts" ADD CONSTRAINT "house_hunts_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingestion_sources" ADD CONSTRAINT "ingestion_sources_hunt_id_house_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."house_hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_feedback" ADD CONSTRAINT "listing_feedback_hunt_id_house_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."house_hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_feedback" ADD CONSTRAINT "listing_feedback_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_feedback" ADD CONSTRAINT "listing_feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_hunt_id_house_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."house_hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_seen_listing_id_seen_listings_id_fk" FOREIGN KEY ("seen_listing_id") REFERENCES "public"."seen_listings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD CONSTRAINT "pipeline_runs_hunt_id_house_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."house_hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seen_listings" ADD CONSTRAINT "seen_listings_hunt_id_house_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."house_hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seen_listings" ADD CONSTRAINT "seen_listings_source_id_ingestion_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."ingestion_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_user_id_idx" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "hud_income_limits_state_fy_prog_size_idx" ON "hud_income_limits" USING btree ("state","fiscal_year","program","household_size");--> statement-breakpoint
CREATE INDEX "listings_feed_idx" ON "listings" USING btree ("hunt_id","application_status","judge_score" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "listings_unnotified_tier_idx" ON "listings" USING btree ("hunt_id","judge_tier") WHERE "listings"."notified_at" IS NULL;--> statement-breakpoint
CREATE INDEX "seen_listings_hunt_addr_hash_idx" ON "seen_listings" USING btree ("hunt_id","canonical_address_hash");--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verifications_identifier_idx" ON "verifications" USING btree ("identifier");