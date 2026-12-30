import { and, type Database, eq, houseHuntMembers } from '@housing-scout/db';
import { type HuntRole, hasMinimumHuntRole } from '@housing-scout/shared';
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuthInstance } from '../auth.js';
import { sendApiError } from '../http/errors.js';

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
}

export interface HuntMembershipContext {
  id: string;
  huntId: string;
  userId: string;
  role: HuntRole;
  digestSubscribed: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthenticatedUser;
    huntMembership?: HuntMembershipContext;
  }
}

export function createRequireAuth(auth: AuthInstance) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
    });
    if (!session) {
      sendApiError(reply, 401, 'UNAUTHORIZED', 'Sign in required.', request.id);
      return;
    }
    request.authUser = {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
    };
  };
}

const ROLE_FORBIDDEN_MESSAGES: Record<HuntRole, string> = {
  viewer: 'Hunt access is required.',
  editor: 'Editor or Owner access is required for this action.',
  owner: 'Only the search owner can perform this action.',
};

/**
 * Verifies membership in `house_hunt_members` for `:huntId`.
 * Returns `404` for non-members (preventing hunt UUID enumeration) and `403`
 * when a member lacks `minimumRole`.
 */
export function createRequireHuntRole(db: Database, minimumRole: HuntRole) {
  return async function requireHuntRole(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const user = request.authUser;
    if (!user) {
      sendApiError(reply, 401, 'UNAUTHORIZED', 'Sign in required.', request.id);
      return;
    }

    const params = request.params as { huntId?: string };
    const huntId = params?.huntId;
    if (!huntId) {
      sendApiError(reply, 400, 'INVALID_HUNT_ID', 'A valid hunt ID is required.', request.id);
      return;
    }

    const [membership] = await db
      .select({
        id: houseHuntMembers.id,
        huntId: houseHuntMembers.huntId,
        userId: houseHuntMembers.userId,
        role: houseHuntMembers.role,
        digestSubscribed: houseHuntMembers.digestSubscribed,
      })
      .from(houseHuntMembers)
      .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.userId, user.id)))
      .limit(1);

    if (!membership) {
      sendApiError(reply, 404, 'HUNT_NOT_FOUND', 'Housing search not found.', request.id);
      return;
    }

    if (!hasMinimumHuntRole(membership.role, minimumRole)) {
      sendApiError(reply, 403, 'FORBIDDEN_ROLE', ROLE_FORBIDDEN_MESSAGES[minimumRole], request.id);
      return;
    }

    request.huntMembership = membership;
  };
}
