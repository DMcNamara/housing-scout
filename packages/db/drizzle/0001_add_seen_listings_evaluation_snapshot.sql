ALTER TABLE "seen_listings" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "seen_listings" ADD COLUMN "url" text;--> statement-breakpoint
ALTER TABLE "seen_listings" ADD COLUMN "extracted_features" jsonb;--> statement-breakpoint
ALTER TABLE "seen_listings" ADD COLUMN "judge_score" integer;--> statement-breakpoint
ALTER TABLE "seen_listings" ADD COLUMN "judge_summary" text;--> statement-breakpoint
ALTER TABLE "seen_listings" ADD CONSTRAINT "seen_listings_judge_score_check" CHECK ("seen_listings"."judge_score" >= 0 AND "seen_listings"."judge_score" <= 100);--> statement-breakpoint
-- Backfill rows that have a saved listing. Judge columns describe the latest evaluation, so a
-- listing that was later rejected keeps them null.
UPDATE "seen_listings" AS s
SET "title" = l."title",
    "url" = l."url",
    "extracted_features" = l."extracted_features",
    "judge_score" = CASE WHEN s."disposition" = 'matched' THEN l."judge_score" END,
    "judge_summary" = CASE WHEN s."disposition" = 'matched' THEN l."judge_summary" END
FROM "listings" AS l
WHERE l."seen_listing_id" = s."id";--> statement-breakpoint
-- Judge rejections recorded their score inside reject_reason.
UPDATE "seen_listings"
SET "judge_score" = substring("reject_reason" from '^JUDGE_SCORE_([0-9]{1,3})$')::integer
WHERE "disposition" = 'rejected_judge'
  AND "reject_reason" ~ '^JUDGE_SCORE_([0-9]|[1-9][0-9]|100)$';
