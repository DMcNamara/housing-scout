import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureTestDatabase, resolveTestDatabaseUrl } from './test-db.js';

function readMigration(name: string): string[] {
  return readFileSync(new URL(`../../drizzle/${name}.sql`, import.meta.url), 'utf8').split(
    '--> statement-breakpoint',
  );
}

describe('0001 seen_listings evaluation snapshot backfill', () => {
  // Own database: the migration must run over rows that predate its columns.
  const dbName = `housing_scout_test_backfill_${randomUUID().slice(0, 8)}`;
  const url = new URL(resolveTestDatabaseUrl());
  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  url.pathname = `/${dbName}`;
  let client: pg.Client;

  beforeAll(async () => {
    await ensureTestDatabase(url.toString());
    client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    for (const statement of readMigration('0000_initial_schema')) await client.query(statement);
  });

  afterAll(async () => {
    await client.end();
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    await admin.end();
  });

  it('copies saved listings, parses judge scores, and leaves other rejections null', async () => {
    await client.query(`INSERT INTO users (id, name, email) VALUES ('u', 'U', 'u@example.com')`);
    const hunt = await client.query(
      `INSERT INTO house_hunts (owner_id, name, structured_criteria, preferences_doc, rendered_prompt)
       VALUES ('u', 'H', '{}', '{}', '') RETURNING id`,
    );
    const huntId = hunt.rows[0].id;
    const source = await client.query(
      `INSERT INTO ingestion_sources (hunt_id, adapter_type, label, config)
       VALUES ($1, 'lihp', 'LIHP', '{}') RETURNING id`,
      [huntId],
    );
    const addSeen = async (externalId: string, disposition: string, reason: string | null) => {
      const res = await client.query(
        `INSERT INTO seen_listings (hunt_id, source_id, external_id, content_hash, disposition, reject_reason)
         VALUES ($1, $2, $3, 'h', $4, $5) RETURNING id`,
        [huntId, source.rows[0].id, externalId, disposition, reason],
      );
      return res.rows[0].id as string;
    };
    const addListing = (seenId: string) =>
      client.query(
        `INSERT INTO listings (hunt_id, seen_listing_id, source_type, title, url, raw_text,
           extracted_features, judge_score, judge_tier, judge_summary, judge_pros, judge_cons, verify_with_landlord)
         VALUES ($1, $2, 'lihp', 'Home', 'https://example.org/a', 'text', '{"a":1}', 88, 'strong', 'Good fit', '[]', '[]', '[]')`,
        [huntId, seenId],
      );
    await addListing(await addSeen('saved', 'matched', null));
    await addListing(await addSeen('later-rejected', 'rejected_hard_filter', 'OVER_MAX_RENT: x'));
    await addSeen('judge', 'rejected_judge', 'JUDGE_SCORE_42');
    await addSeen('rule', 'rejected_hard_filter', 'OVER_MAX_RENT: x');

    for (const statement of readMigration('0001_add_seen_listings_evaluation_snapshot')) {
      await client.query(statement);
    }

    const { rows } = await client.query(
      `SELECT external_id, title, url, extracted_features, judge_score, judge_summary
       FROM seen_listings ORDER BY external_id`,
    );
    const empty = { title: null, url: null, extracted_features: null, judge_summary: null };
    const copied = {
      title: 'Home',
      url: 'https://example.org/a',
      extracted_features: { a: 1 },
    };
    expect(rows).toEqual([
      { external_id: 'judge', ...empty, judge_score: 42 },
      { external_id: 'later-rejected', ...copied, judge_score: null, judge_summary: null },
      { external_id: 'rule', ...empty, judge_score: null },
      { external_id: 'saved', ...copied, judge_score: 88, judge_summary: 'Good fit' },
    ]);
  });
});
