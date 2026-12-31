import {
  accounts,
  type Database,
  houseHuntAllowedEmails,
  houseHuntMembers,
  inArray,
  sessions,
  sql,
  users,
  verifications,
} from '@housing-scout/db';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';

export const INVITE_REQUIRED_MESSAGE =
  'Housing Scout is invite-only. Ask the search owner to add your Google email address.';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function parseBootstrapAdminEmails(raw: string | undefined): Set<string> {
  const result = new Set<string>();
  if (!raw) return result;
  for (const part of raw.split(',')) {
    const normalized = normalizeEmail(part);
    if (normalized) result.add(normalized);
  }
  return result;
}

/**
 * Checks whether an email may create a new user account under the closed
 * Google OAuth allowlist (`BOOTSTRAP_ADMIN_EMAILS` or `house_hunt_allowed_emails`).
 */
export async function checkEmailAllowed(
  db: Database,
  bootstrapAdminEmails: ReadonlySet<string>,
  rawEmail: string,
): Promise<boolean> {
  const email = normalizeEmail(rawEmail);
  if (bootstrapAdminEmails.has(email)) {
    return true;
  }
  const [match] = await db
    .select({ id: houseHuntAllowedEmails.id })
    .from(houseHuntAllowedEmails)
    .where(sql`lower(${houseHuntAllowedEmails.email}) = ${email}`)
    .limit(1);
  return Boolean(match);
}

/**
 * Promotes any pending `house_hunt_allowed_emails` rows for `rawEmail` into
 * `house_hunt_members` and deletes the consumed allowlist entries.
 */
export async function promoteAllowedEmailsForUser(
  db: Database,
  userId: string,
  rawEmail: string,
): Promise<number> {
  const email = normalizeEmail(rawEmail);
  const pending = await db
    .select()
    .from(houseHuntAllowedEmails)
    .where(sql`lower(${houseHuntAllowedEmails.email}) = ${email}`);

  if (pending.length === 0) {
    return 0;
  }

  for (const entry of pending) {
    await db
      .insert(houseHuntMembers)
      .values({
        huntId: entry.huntId,
        userId,
        role: entry.role,
        digestSubscribed: entry.digestSubscribed,
      })
      .onConflictDoNothing({
        target: [houseHuntMembers.huntId, houseHuntMembers.userId],
      });
  }

  await db.delete(houseHuntAllowedEmails).where(
    inArray(
      houseHuntAllowedEmails.id,
      pending.map((row) => row.id),
    ),
  );

  return pending.length;
}

export interface CreateAuthOptions {
  db: Database;
  baseURL: string;
  secret: string;
  trustedOrigins?: string[];
  googleClientId?: string;
  googleClientSecret?: string;
  bootstrapAdminEmails?: ReadonlySet<string>;
}

function buildDefaultTrustedOrigins(): string[] {
  const origins = new Set<string>();
  if (process.env.NODE_ENV !== 'production') {
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
  }
  const webAppUrl = process.env.WEB_APP_URL?.trim().replace(/\/+$/, '');
  if (webAppUrl) {
    origins.add(webAppUrl);
  }
  return [...origins];
}

export function createAuth(options: CreateAuthOptions) {
  const bootstrapAdmins =
    options.bootstrapAdminEmails ?? parseBootstrapAdminEmails(process.env.BOOTSTRAP_ADMIN_EMAILS);
  const googleClientId = options.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '';
  const googleClientSecret = options.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? '';
  const trustedOrigins = options.trustedOrigins ?? buildDefaultTrustedOrigins();

  return betterAuth({
    baseURL: options.baseURL,
    secret: options.secret,
    trustedOrigins,
    database: drizzleAdapter(options.db, {
      provider: 'pg',
      usePlural: true,
      schema: {
        users,
        sessions,
        accounts,
        verifications,
      },
    }),
    emailAndPassword: {
      enabled: false,
    },
    socialProviders: {
      google: {
        clientId: googleClientId,
        clientSecret: googleClientSecret,
      },
    },
    advanced: {
      useSecureCookies: process.env.NODE_ENV === 'production',
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const email = normalizeEmail(user.email);
            const allowed = await checkEmailAllowed(options.db, bootstrapAdmins, email);
            if (!allowed) {
              throw new APIError('FORBIDDEN', {
                code: 'INVITE_REQUIRED',
                message: INVITE_REQUIRED_MESSAGE,
              });
            }
            return {
              data: {
                ...user,
                email,
              },
            };
          },
          after: async (user) => {
            await promoteAllowedEmailsForUser(options.db, user.id, user.email);
          },
        },
      },
    },
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;
