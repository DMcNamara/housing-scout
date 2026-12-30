import {
  and,
  type Database,
  eq,
  houseHuntAllowedEmails,
  houseHuntMembers,
  houseHunts,
  sql,
  users,
} from '@housing-scout/db';
import {
  AddMemberRequestSchema,
  AddMemberResponseSchema,
  type AllowedEmailDto,
  ApiErrorEnvelopeSchema,
  DeleteMemberResponseSchema,
  HuntIdParamsSchema,
  type HuntMemberDto,
  HuntMemberParamsSchema,
  UpdateMemberRequestSchema,
  UpdateMemberResponseSchema,
} from '@housing-scout/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { normalizeEmail } from '../auth.js';
import type { EmailSender } from '../email/sender.js';
import { sendApiError } from '../http/errors.js';
import type { createRequireAuth } from '../middleware/auth.js';
import { createRequireHuntRole } from '../middleware/auth.js';

export interface RegisterMemberRoutesOptions {
  db: Database;
  requireAuth: ReturnType<typeof createRequireAuth>;
  emailSender?: EmailSender;
  appBaseUrl?: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function toAllowedEmailDto(row: typeof houseHuntAllowedEmails.$inferSelect): AllowedEmailDto {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    digestSubscribed: row.digestSubscribed,
    invitedByUserId: row.invitedByUserId,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadMemberDtoById(
  db: Database,
  huntId: string,
  memberId: string,
): Promise<HuntMemberDto | null> {
  const [row] = await db
    .select({
      id: houseHuntMembers.id,
      userId: houseHuntMembers.userId,
      name: users.name,
      email: users.email,
      role: houseHuntMembers.role,
      digestSubscribed: houseHuntMembers.digestSubscribed,
      joinedAt: houseHuntMembers.joinedAt,
    })
    .from(houseHuntMembers)
    .innerJoin(users, eq(houseHuntMembers.userId, users.id))
    .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.id, memberId)))
    .limit(1);

  if (!row) return null;
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    email: row.email,
    role: row.role,
    digestSubscribed: row.digestSubscribed,
    joinedAt: row.joinedAt.toISOString(),
  };
}

export function registerMemberRoutes(
  app: FastifyInstance,
  options: RegisterMemberRoutesOptions,
): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { db, requireAuth, emailSender, appBaseUrl } = options;

  const requireViewer = createRequireHuntRole(db, 'viewer');
  const requireOwner = createRequireHuntRole(db, 'owner');

  typedApp.route({
    method: 'POST',
    url: '/api/hunts/:huntId/members',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntIdParamsSchema,
      body: AddMemberRequestSchema,
      response: {
        200: AddMemberResponseSchema,
        201: AddMemberResponseSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
        409: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const actor = request.authUser;
      if (!actor) {
        return sendApiError(reply, 401, 'UNAUTHORIZED', 'Sign in required.', request.id);
      }

      const huntId = request.params.huntId;
      const email = normalizeEmail(request.body.email);

      const [huntRow] = await db
        .select({ id: houseHunts.id, name: houseHunts.name })
        .from(houseHunts)
        .where(eq(houseHunts.id, huntId))
        .limit(1);

      if (!huntRow) {
        return sendApiError(reply, 404, 'HUNT_NOT_FOUND', 'Housing search not found.', request.id);
      }

      const [existingUser] = await db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`)
        .limit(1);

      if (existingUser) {
        const [existingMembership] = await db
          .select({
            id: houseHuntMembers.id,
            role: houseHuntMembers.role,
          })
          .from(houseHuntMembers)
          .where(
            and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.userId, existingUser.id)),
          )
          .limit(1);

        if (existingMembership) {
          if (existingMembership.role === 'owner') {
            return sendApiError(
              reply,
              409,
              'ALREADY_OWNER',
              'That email address is already the owner of this housing search.',
              request.id,
            );
          }
          const member = await loadMemberDtoById(db, huntId, existingMembership.id);
          return reply.code(200).send({
            status: 'existing_member',
            ...(member ? { member } : {}),
          });
        }

        const [inserted] = await db
          .insert(houseHuntMembers)
          .values({
            huntId,
            userId: existingUser.id,
            role: request.body.role,
            digestSubscribed: request.body.digestSubscribed,
          })
          .onConflictDoNothing({
            target: [houseHuntMembers.huntId, houseHuntMembers.userId],
          })
          .returning({ id: houseHuntMembers.id });

        let memberId = inserted?.id;
        if (!memberId) {
          const [refetched] = await db
            .select({ id: houseHuntMembers.id })
            .from(houseHuntMembers)
            .where(
              and(
                eq(houseHuntMembers.huntId, huntId),
                eq(houseHuntMembers.userId, existingUser.id),
              ),
            )
            .limit(1);
          memberId = refetched?.id;
        }

        const member = memberId ? await loadMemberDtoById(db, huntId, memberId) : null;
        if (emailSender && request.body.sendNotificationEmail) {
          void sendCollaboratorNotification(
            request,
            emailSender,
            email,
            huntRow.name,
            request.body.role,
            appBaseUrl,
          );
        }

        return reply.code(201).send({
          status: 'added_member',
          ...(member ? { member } : {}),
        });
      }

      const [allowlisted] = await db
        .insert(houseHuntAllowedEmails)
        .values({
          huntId,
          email,
          role: request.body.role,
          digestSubscribed: request.body.digestSubscribed,
          invitedByUserId: actor.id,
        })
        .onConflictDoUpdate({
          target: [houseHuntAllowedEmails.huntId, houseHuntAllowedEmails.email],
          set: {
            role: request.body.role,
            digestSubscribed: request.body.digestSubscribed,
            invitedByUserId: actor.id,
          },
        })
        .returning();

      if (!allowlisted) {
        throw new Error('Failed to upsert allowed email entry.');
      }

      if (emailSender && request.body.sendNotificationEmail) {
        void sendCollaboratorNotification(
          request,
          emailSender,
          email,
          huntRow.name,
          request.body.role,
          appBaseUrl,
        );
      }

      return reply.code(201).send({
        status: 'allowlisted',
        allowedEmail: toAllowedEmailDto(allowlisted),
      });
    },
  });

  typedApp.route({
    method: 'PATCH',
    url: '/api/hunts/:huntId/members/:memberId',
    preValidation: [requireAuth],
    preHandler: [requireViewer],
    schema: {
      params: HuntMemberParamsSchema,
      body: UpdateMemberRequestSchema,
      response: {
        200: UpdateMemberResponseSchema,
        400: ApiErrorEnvelopeSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const membership = request.huntMembership;
      if (!membership) {
        return sendApiError(reply, 404, 'HUNT_NOT_FOUND', 'Housing search not found.', request.id);
      }

      const { huntId, memberId } = request.params;
      const isOwner = membership.role === 'owner';

      if (!isOwner) {
        if (memberId !== membership.id || request.body.role !== undefined) {
          return sendApiError(
            reply,
            403,
            'FORBIDDEN_ROLE',
            'You may only update your own daily email preference.',
            request.id,
          );
        }

        await db
          .update(houseHuntMembers)
          .set({ digestSubscribed: request.body.digestSubscribed })
          .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.id, memberId)));

        const member = await loadMemberDtoById(db, huntId, memberId);
        if (!member) {
          return sendApiError(
            reply,
            404,
            'MEMBER_NOT_FOUND',
            'Collaborator not found.',
            request.id,
          );
        }

        return reply.code(200).send({
          kind: 'member',
          member,
        });
      }

      const [targetMember] = await db
        .select({
          id: houseHuntMembers.id,
          role: houseHuntMembers.role,
        })
        .from(houseHuntMembers)
        .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.id, memberId)))
        .limit(1);

      if (targetMember) {
        if (targetMember.role === 'owner' && request.body.role !== undefined) {
          return sendApiError(
            reply,
            400,
            'CANNOT_MODIFY_OWNER_ROLE',
            'The search owner role cannot be changed.',
            request.id,
          );
        }

        await db
          .update(houseHuntMembers)
          .set({
            ...(request.body.digestSubscribed !== undefined
              ? { digestSubscribed: request.body.digestSubscribed }
              : {}),
            ...(request.body.role !== undefined ? { role: request.body.role } : {}),
          })
          .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.id, memberId)));

        const member = await loadMemberDtoById(db, huntId, memberId);
        if (!member) {
          return sendApiError(
            reply,
            404,
            'MEMBER_NOT_FOUND',
            'Collaborator not found.',
            request.id,
          );
        }
        return reply.code(200).send({
          kind: 'member',
          member,
        });
      }

      const [updatedAllowed] = await db
        .update(houseHuntAllowedEmails)
        .set({
          ...(request.body.digestSubscribed !== undefined
            ? { digestSubscribed: request.body.digestSubscribed }
            : {}),
          ...(request.body.role !== undefined ? { role: request.body.role } : {}),
        })
        .where(
          and(eq(houseHuntAllowedEmails.huntId, huntId), eq(houseHuntAllowedEmails.id, memberId)),
        )
        .returning();

      if (updatedAllowed) {
        return reply.code(200).send({
          kind: 'allowed_email',
          allowedEmail: toAllowedEmailDto(updatedAllowed),
        });
      }

      return sendApiError(reply, 404, 'MEMBER_NOT_FOUND', 'Collaborator not found.', request.id);
    },
  });

  typedApp.route({
    method: 'DELETE',
    url: '/api/hunts/:huntId/members/:memberId',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntMemberParamsSchema,
      response: {
        200: DeleteMemberResponseSchema,
        400: ApiErrorEnvelopeSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const { huntId, memberId } = request.params;

      const [targetMember] = await db
        .select({
          id: houseHuntMembers.id,
          role: houseHuntMembers.role,
        })
        .from(houseHuntMembers)
        .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.id, memberId)))
        .limit(1);

      if (targetMember) {
        if (targetMember.role === 'owner') {
          return sendApiError(
            reply,
            400,
            'CANNOT_REMOVE_OWNER',
            'The search owner cannot be removed.',
            request.id,
          );
        }

        await db
          .delete(houseHuntMembers)
          .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.id, memberId)));

        return reply.code(200).send({
          deleted: true,
          id: memberId,
          kind: 'member',
        });
      }

      const [deletedAllowed] = await db
        .delete(houseHuntAllowedEmails)
        .where(
          and(eq(houseHuntAllowedEmails.huntId, huntId), eq(houseHuntAllowedEmails.id, memberId)),
        )
        .returning({ id: houseHuntAllowedEmails.id });

      if (deletedAllowed) {
        return reply.code(200).send({
          deleted: true,
          id: memberId,
          kind: 'allowed_email',
        });
      }

      return sendApiError(reply, 404, 'MEMBER_NOT_FOUND', 'Collaborator not found.', request.id);
    },
  });
}

async function sendCollaboratorNotification(
  request: { log: { warn: (obj: Record<string, unknown>, msg: string) => void } },
  emailSender: EmailSender,
  recipientEmail: string,
  huntName: string,
  role: 'editor' | 'viewer',
  appBaseUrl: string | undefined,
): Promise<void> {
  const baseUrl = (appBaseUrl ?? process.env.BETTER_AUTH_URL ?? 'http://localhost:5173').replace(
    /\/+$/,
    '',
  );
  const loginUrl = `${baseUrl}/login`;
  const roleLabel = role === 'editor' ? 'Editor (can review and rate listings)' : 'Viewer';
  try {
    await emailSender.send({
      to: recipientEmail,
      subject: `You've been added to ${huntName} on Housing Scout`,
      html: [
        `<div style="font-family: system-ui, -apple-system, sans-serif; font-size: 18px; line-height: 1.6; color: #111827;">`,
        `<p>You have been added to <strong>${escapeHtml(huntName)}</strong> as a <strong>${escapeHtml(roleLabel)}</strong>.</p>`,
        `<p><a href="${escapeHtml(loginUrl)}" style="display: inline-block; padding: 12px 20px; background: #1e3a8a; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600;">Sign in with Google</a></p>`,
        `<p style="font-size: 16px; color: #374151;">Sign in with your Google account (${escapeHtml(recipientEmail)}). No separate password is needed.</p>`,
        `</div>`,
      ].join(''),
      text: `You have been added to ${huntName} as a ${roleLabel}. Sign in with Google (${recipientEmail}) at ${loginUrl}.`,
    });
  } catch (err) {
    request.log.warn({ err, recipientEmail }, 'Failed to send collaborator notification email');
  }
}
