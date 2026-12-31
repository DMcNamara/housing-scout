import {
  ADAPTER_TYPES,
  APPLICATION_STATUSES,
  type ExtractedFeatures,
  FEEDBACK_RATINGS,
  FEEDBACK_REPORT_FLAGS,
  FEEDBACK_SOURCES,
  type HouseHuntMemoryDoc,
  HUD_PROGRAMS,
  HUNT_ROLES,
  INBOUND_EMAIL_PROVIDERS,
  INBOUND_EMAIL_STATUSES,
  INGESTION_LAST_STATUSES,
  INVITE_ROLES,
  JUDGE_TIERS,
  PIPELINE_TRIGGERS,
  SEEN_DISPOSITIONS,
  type StructuredCriteria,
} from '@housing-scout/shared';
import { desc, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { enumCheck, uuidv7Pk } from './helpers.js';

// ---------------------------------------------------------------------------
// Identity Subsystem (Better Auth managed; Google OAuth only; usePlural: true)
// ---------------------------------------------------------------------------

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('sessions_user_id_idx').on(table.userId)],
);

export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('accounts_user_id_idx').on(table.userId)],
);

export const verifications = pgTable(
  'verifications',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('verifications_identifier_idx').on(table.identifier)],
);

// ---------------------------------------------------------------------------
// Domain Subsystem (PostgreSQL 18 native uuidv7(), D7 FK delete policy)
// ---------------------------------------------------------------------------

export const houseHunts = pgTable(
  'house_hunts',
  {
    id: uuidv7Pk(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    structuredCriteria: jsonb('structured_criteria').$type<StructuredCriteria>().notNull(),
    preferencesDoc: jsonb('preferences_doc').$type<HouseHuntMemoryDoc>().notNull(),
    renderedPrompt: text('rendered_prompt').notNull(),
    timezone: text('timezone').notNull().default('America/New_York'),
    digestTimeLocal: text('digest_time_local').notNull().default('08:00'),
    lastDigestSentLocalDate: date('last_digest_sent_local_date'),
    inboundAlias: text('inbound_alias')
      .notNull()
      .unique()
      .default(sql`'hunt-' || substr(md5(gen_random_uuid()::text), 1, 10)`),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'house_hunts_digest_time_local_check',
      sql`${table.digestTimeLocal} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
    ),
    check('house_hunts_inbound_alias_check', sql`${table.inboundAlias} ~ '^hunt-[a-z0-9]{10}$'`),
  ],
);

export const houseHuntMembers = pgTable(
  'house_hunt_members',
  {
    id: uuidv7Pk(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => houseHunts.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: HUNT_ROLES }).notNull(),
    digestSubscribed: boolean('digest_subscribed').notNull().default(true),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('house_hunt_members_hunt_user_uq').on(table.huntId, table.userId),
    enumCheck('house_hunt_members_role_check', table.role, HUNT_ROLES),
  ],
);

export const houseHuntAllowedEmails = pgTable(
  'house_hunt_allowed_emails',
  {
    id: uuidv7Pk(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => houseHunts.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role', { enum: INVITE_ROLES }).notNull(),
    digestSubscribed: boolean('digest_subscribed').notNull().default(true),
    invitedByUserId: text('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('house_hunt_allowed_emails_hunt_email_uq').on(table.huntId, table.email),
    enumCheck('house_hunt_allowed_emails_role_check', table.role, INVITE_ROLES),
  ],
);

export const ingestionSources = pgTable(
  'ingestion_sources',
  {
    id: uuidv7Pk(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => houseHunts.id, { onDelete: 'cascade' }),
    adapterType: text('adapter_type', { enum: ADAPTER_TYPES }).notNull(),
    label: text('label').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    enabled: boolean('enabled').notNull().default(true),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    lastStatus: text('last_status', { enum: INGESTION_LAST_STATUSES }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    enumCheck('ingestion_sources_adapter_type_check', table.adapterType, ADAPTER_TYPES),
    enumCheck('ingestion_sources_last_status_check', table.lastStatus, INGESTION_LAST_STATUSES),
  ],
);

export const inboundEmails = pgTable(
  'inbound_emails',
  {
    id: uuidv7Pk(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => houseHunts.id, { onDelete: 'cascade' }),
    provider: text('provider', { enum: INBOUND_EMAIL_PROVIDERS }).notNull(),
    providerMessageId: text('provider_message_id').notNull(),
    fromAddress: text('from_address').notNull(),
    toAddress: text('to_address').notNull(),
    subject: text('subject').notNull(),
    textBody: text('text_body'),
    htmlBody: text('html_body'),
    status: text('status', { enum: INBOUND_EMAIL_STATUSES }).notNull().default('pending'),
    confirmationUrl: text('confirmation_url'),
    confirmationCode: text('confirmation_code'),
    candidatesExtracted: integer('candidates_extracted').notNull().default(0),
    errorMessage: text('error_message'),
    receivedLocalDate: date('received_local_date').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    prunedAt: timestamp('pruned_at', { withTimezone: true }),
  },
  (table) => [
    unique('inbound_emails_hunt_provider_msg_uq').on(table.huntId, table.providerMessageId),
    index('inbound_emails_hunt_status_received_idx').on(
      table.huntId,
      table.status,
      table.receivedAt,
    ),
    index('inbound_emails_hunt_local_date_idx').on(table.huntId, table.receivedLocalDate),
    index('inbound_emails_prune_idx').on(table.processedAt).where(sql`${table.prunedAt} IS NULL`),
    enumCheck('inbound_emails_provider_check', table.provider, INBOUND_EMAIL_PROVIDERS),
    enumCheck('inbound_emails_status_check', table.status, INBOUND_EMAIL_STATUSES),
  ],
);

export const seenListings = pgTable(
  'seen_listings',
  {
    id: uuidv7Pk(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => houseHunts.id, { onDelete: 'cascade' }),
    // NO ACTION: blocks deleting a source with listings; hunt cascade still succeeds.
    sourceId: uuid('source_id')
      .notNull()
      .references(() => ingestionSources.id, { onDelete: 'no action' }),
    externalId: text('external_id').notNull(),
    canonicalAddressHash: text('canonical_address_hash'),
    contentHash: text('content_hash').notNull(),
    disposition: text('disposition', { enum: SEEN_DISPOSITIONS }).notNull(),
    rejectReason: text('reject_reason'),
    // Snapshot of the latest evaluation, saved or rejected (specs/11 §2.1). Owner-only data.
    title: text('title'),
    url: text('url'),
    extractedFeatures: jsonb('extracted_features').$type<ExtractedFeatures>(),
    judgeScore: integer('judge_score'),
    judgeSummary: text('judge_summary'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('seen_listings_hunt_source_external_uq').on(
      table.huntId,
      table.sourceId,
      table.externalId,
    ),
    index('seen_listings_hunt_addr_hash_idx').on(table.huntId, table.canonicalAddressHash),
    enumCheck('seen_listings_disposition_check', table.disposition, SEEN_DISPOSITIONS),
    check(
      'seen_listings_judge_score_check',
      sql`${table.judgeScore} >= 0 AND ${table.judgeScore} <= 100`,
    ),
  ],
);

export const listings = pgTable(
  'listings',
  {
    id: uuidv7Pk(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => houseHunts.id, { onDelete: 'cascade' }),
    // NO ACTION: blocks pruning seen_listings backing saved listings; hunt cascade still succeeds.
    seenListingId: uuid('seen_listing_id')
      .notNull()
      .references(() => seenListings.id, { onDelete: 'no action' }),
    sourceType: text('source_type', { enum: ADAPTER_TYPES }).notNull(),
    url: text('url'),
    alternateUrls: jsonb('alternate_urls').$type<string[]>().notNull().default([]),
    title: text('title').notNull(),
    address: text('address'),
    municipality: text('municipality'),
    state: text('state'),
    postalCode: text('postal_code'),
    rawText: text('raw_text').notNull(),
    extractedFeatures: jsonb('extracted_features').$type<ExtractedFeatures>().notNull(),
    judgeScore: integer('judge_score').notNull(),
    judgeTier: text('judge_tier', { enum: JUDGE_TIERS }).notNull(),
    judgeSummary: text('judge_summary').notNull(),
    judgePros: jsonb('judge_pros').$type<string[]>().notNull(),
    judgeCons: jsonb('judge_cons').$type<string[]>().notNull(),
    verifyWithLandlord: jsonb('verify_with_landlord').$type<string[]>().notNull(),
    applicationStatus: text('application_status', { enum: APPLICATION_STATUSES })
      .notNull()
      .default('new'),
    applicationDeadline: timestamp('application_deadline', { withTimezone: true }),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('listings_hunt_seen_listing_uq').on(table.huntId, table.seenListingId),
    check(
      'listings_judge_score_check',
      sql`${table.judgeScore} >= 0 AND ${table.judgeScore} <= 100`,
    ),
    enumCheck('listings_source_type_check', table.sourceType, ADAPTER_TYPES),
    enumCheck('listings_judge_tier_check', table.judgeTier, JUDGE_TIERS),
    enumCheck('listings_application_status_check', table.applicationStatus, APPLICATION_STATUSES),
    index('listings_feed_idx').on(
      table.huntId,
      table.applicationStatus,
      desc(table.judgeScore),
      desc(table.id),
    ),
    index('listings_unnotified_tier_idx')
      .on(table.huntId, table.judgeTier)
      .where(sql`${table.notifiedAt} IS NULL`),
  ],
);

export const listingFeedback = pgTable(
  'listing_feedback',
  {
    id: uuidv7Pk(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => houseHunts.id, { onDelete: 'cascade' }),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    rating: text('rating', { enum: FEEDBACK_RATINGS }),
    reportFlag: text('report_flag', { enum: FEEDBACK_REPORT_FLAGS }),
    commentText: text('comment_text'),
    source: text('source', { enum: FEEDBACK_SOURCES }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'listing_feedback_rating_or_flag_check',
      sql`${table.rating} IS NOT NULL OR ${table.reportFlag} IS NOT NULL`,
    ),
    enumCheck('listing_feedback_rating_check', table.rating, FEEDBACK_RATINGS),
    enumCheck('listing_feedback_report_flag_check', table.reportFlag, FEEDBACK_REPORT_FLAGS),
    enumCheck('listing_feedback_source_check', table.source, FEEDBACK_SOURCES),
  ],
);

export const pipelineRuns = pgTable(
  'pipeline_runs',
  {
    id: uuidv7Pk(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => houseHunts.id, { onDelete: 'cascade' }),
    trigger: text('trigger', { enum: PIPELINE_TRIGGERS }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    stats: jsonb('stats').$type<Record<string, unknown>>().notNull(),
    tokenUsage: jsonb('token_usage').$type<Record<string, unknown>>().notNull(),
    errors: jsonb('errors').$type<unknown[]>().notNull().default([]),
  },
  (table) => [enumCheck('pipeline_runs_trigger_check', table.trigger, PIPELINE_TRIGGERS)],
);

export const hudIncomeLimits = pgTable(
  'hud_income_limits',
  {
    id: uuidv7Pk(),
    hudAreaEntityId: text('hud_area_entity_id').notNull(),
    areaName: text('area_name').notNull(),
    state: text('state').notNull(),
    countiesOrMunicipalities: jsonb('counties_or_municipalities').$type<string[]>().notNull(),
    fiscalYear: integer('fiscal_year').notNull(),
    program: text('program', { enum: HUD_PROGRAMS }).notNull(),
    householdSize: integer('household_size').notNull(),
    medianFamilyIncomeUsd: integer('median_family_income_usd').notNull(),
    limitsByAmiPercent: jsonb('limits_by_ami_percent').$type<Record<string, number>>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('hud_income_limits_area_fy_prog_size_uq').on(
      table.hudAreaEntityId,
      table.fiscalYear,
      table.program,
      table.householdSize,
    ),
    check(
      'hud_income_limits_household_size_check',
      sql`${table.householdSize} >= 1 AND ${table.householdSize} <= 8`,
    ),
    enumCheck('hud_income_limits_program_check', table.program, HUD_PROGRAMS),
    index('hud_income_limits_state_fy_prog_size_idx').on(
      table.state,
      table.fiscalYear,
      table.program,
      table.householdSize,
    ),
  ],
);
