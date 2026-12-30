import type { AllowedEmailDto, HuntMemberDto, InviteRole } from '@housing-scout/shared';
import { type FormEvent, useId, useState } from 'react';
import { addHuntMember, deleteHuntMember, updateHuntMember } from '../lib/api.js';
import { ConfirmDialog } from './ui/ConfirmDialog.js';

export interface CollaboratorsManagerProps {
  huntId: string;
  currentUserId: string;
  isOwner: boolean;
  members: HuntMemberDto[];
  allowedEmails?: AllowedEmailDto[];
  onRefresh: () => Promise<void>;
}

interface PendingRemoval {
  id: string;
  label: string;
  kind: 'member' | 'allowed_email';
}

const ROLE_LABELS = {
  owner: 'Owner',
  editor: 'Editor',
  viewer: 'Viewer',
} as const;

export function CollaboratorsManager({
  huntId,
  currentUserId,
  isOwner,
  members,
  allowedEmails = [],
  onRefresh,
}: CollaboratorsManagerProps) {
  const emailInputId = useId();
  const emailHelpId = useId();
  const digestNewId = useId();
  const addFormHeadingId = useId();

  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InviteRole>('editor');
  const [digestSubscribed, setDigestSubscribed] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);

  async function handleAdd(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    const trimmed = email.trim();
    if (!trimmed) {
      setErrorMessage('Please enter a Google email address.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await addHuntMember(huntId, {
        email: trimmed,
        role,
        digestSubscribed,
        sendNotificationEmail: true,
      });
      setEmail('');
      if (result.status === 'added_member') {
        setStatusMessage(`Added ${trimmed} to this search right away.`);
      } else if (result.status === 'existing_member') {
        setStatusMessage(`${trimmed} already has access to this search.`);
      } else {
        setStatusMessage(
          `Added ${trimmed} to the sign-in allowlist. They will join automatically after signing in with Google.`,
        );
      }
      await onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to add collaborator.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleDigest(memberId: string, nextValue: boolean, label: string) {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyId(memberId);
    try {
      await updateHuntMember(huntId, memberId, { digestSubscribed: nextValue });
      setStatusMessage(
        nextValue ? `Daily emails turned on for ${label}.` : `Daily emails paused for ${label}.`,
      );
      await onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to update email preference.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRoleChange(memberId: string, nextRole: InviteRole, label: string) {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyId(memberId);
    try {
      await updateHuntMember(huntId, memberId, { role: nextRole });
      setStatusMessage(`Updated ${label} to ${ROLE_LABELS[nextRole]}.`);
      await onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to update role.');
    } finally {
      setBusyId(null);
    }
  }

  async function confirmRemove() {
    if (!pendingRemoval) return;
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyId(pendingRemoval.id);
    try {
      await deleteHuntMember(huntId, pendingRemoval.id);
      setStatusMessage(`Removed ${pendingRemoval.label}.`);
      setPendingRemoval(null);
      await onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to remove collaborator.');
      setPendingRemoval(null);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="space-y-6 rounded-2xl border-2 border-stone-300 bg-white p-6">
      <div>
        <h2 className="text-2xl font-bold text-stone-950">Collaborators & Daily Emails</h2>
        <p className="mt-1 text-base text-stone-800">
          Everyone listed here can sign in with Google to view this search. Editors can also rate
          apartments and add notes.
        </p>
      </div>

      {statusMessage ? (
        <div
          role="status"
          className="rounded-xl border-2 border-emerald-900 bg-emerald-50 p-4 text-lg font-medium text-emerald-950"
        >
          {statusMessage}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-xl border-2 border-red-800 bg-red-50 p-4 text-lg font-medium text-red-950"
        >
          {errorMessage}
        </div>
      ) : null}

      <div>
        <h3 className="text-xl font-bold text-stone-950">Active Members</h3>
        <ul className="mt-3 space-y-4">
          {members.map((member) => {
            const isSelf = member.userId === currentUserId;
            const canToggleDigest = isOwner || isSelf;
            const isMemberOwner = member.role === 'owner';
            const digestCheckboxId = `digest-member-${member.id}`;
            const roleSelectId = `role-member-${member.id}`;

            return (
              <li
                key={member.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border-2 border-stone-200 bg-stone-50 p-4"
              >
                <div className="space-y-1">
                  <p className="text-lg font-bold text-stone-950">
                    {member.name}{' '}
                    <span className="ml-2 inline-block rounded-full border-2 border-stone-700 bg-white px-3 py-0.5 text-base font-semibold text-stone-900">
                      {ROLE_LABELS[member.role]}
                    </span>
                  </p>
                  <p className="text-base text-stone-800">{member.email}</p>
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  {canToggleDigest ? (
                    <div className="flex items-center gap-2">
                      <input
                        id={digestCheckboxId}
                        type="checkbox"
                        checked={member.digestSubscribed}
                        disabled={busyId === member.id}
                        onChange={(e) => {
                          void handleToggleDigest(member.id, e.target.checked, member.email);
                        }}
                        className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                      />
                      <label
                        htmlFor={digestCheckboxId}
                        className="text-base font-semibold text-stone-950"
                      >
                        Daily emails
                      </label>
                    </div>
                  ) : null}

                  {isOwner && !isMemberOwner ? (
                    <>
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor={roleSelectId}
                          className="text-base font-semibold text-stone-950"
                        >
                          Role
                        </label>
                        <select
                          id={roleSelectId}
                          value={member.role}
                          disabled={busyId === member.id}
                          onChange={(e) => {
                            void handleRoleChange(
                              member.id,
                              e.target.value as InviteRole,
                              member.email,
                            );
                          }}
                          className="tap-target rounded-xl border-2 border-stone-600 bg-white px-3 py-2 text-base font-semibold text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                        >
                          <option value="editor">Editor</option>
                          <option value="viewer">Viewer</option>
                        </select>
                      </div>

                      <button
                        type="button"
                        disabled={busyId === member.id}
                        onClick={() =>
                          setPendingRemoval({
                            id: member.id,
                            label: member.email,
                            kind: 'member',
                          })
                        }
                        aria-label={`Remove collaborator ${member.email}`}
                        className="tap-target rounded-xl border-2 border-red-900 bg-white px-4 py-2 text-base font-semibold text-red-950 hover:bg-red-50 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-red-900 disabled:opacity-60"
                      >
                        Remove
                      </button>
                    </>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {isOwner ? (
        <>
          <div className="border-t-2 border-stone-200 pt-6">
            <h3 className="text-xl font-bold text-stone-950">Pending Google Sign-In Allowlist</h3>
            {allowedEmails.length === 0 ? (
              <p className="mt-2 text-base text-stone-800">
                No pending emails. Anyone you add below who has not signed in yet will appear here.
              </p>
            ) : (
              <ul className="mt-3 space-y-3">
                {allowedEmails.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-4 rounded-xl border-2 border-amber-800 bg-amber-50 p-4"
                  >
                    <div>
                      <p className="text-lg font-semibold text-stone-950">{entry.email}</p>
                      <p className="text-base text-stone-800">
                        Role: {ROLE_LABELS[entry.role]} — Waiting for first Google sign-in
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === entry.id}
                      onClick={() =>
                        setPendingRemoval({
                          id: entry.id,
                          label: entry.email,
                          kind: 'allowed_email',
                        })
                      }
                      aria-label={`Remove pending email ${entry.email}`}
                      className="tap-target rounded-xl border-2 border-red-900 bg-white px-4 py-2 text-base font-semibold text-red-950 hover:bg-red-50 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-red-900 disabled:opacity-60"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <form
            aria-labelledby={addFormHeadingId}
            onSubmit={(event) => {
              void handleAdd(event);
            }}
            className="space-y-4 border-t-2 border-stone-200 pt-6"
          >
            <h3 id={addFormHeadingId} className="text-xl font-bold text-stone-950">
              Add a Collaborator
            </h3>

            <div>
              <label
                htmlFor={emailInputId}
                className="block text-base font-semibold text-stone-950"
              >
                Google email address <span aria-hidden="true">*</span>
              </label>
              <span id={emailHelpId} className="block text-base text-stone-800">
                They will be allowed to sign in with this exact Google email address.
              </span>
              <input
                id={emailInputId}
                name="email"
                type="email"
                required
                autoComplete="email"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-describedby={emailHelpId}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="family.helper@gmail.com"
                className="tap-target mt-2 w-full rounded-xl border-2 border-stone-600 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
              />
            </div>

            <fieldset className="space-y-2">
              <legend className="text-base font-semibold text-stone-950">Permission level</legend>
              <div className="flex flex-wrap gap-6 pt-1">
                <div className="flex items-center gap-2">
                  <input
                    id={`${emailInputId}-editor`}
                    type="radio"
                    name="collaboratorRole"
                    value="editor"
                    checked={role === 'editor'}
                    onChange={() => setRole('editor')}
                    className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                  />
                  <label
                    htmlFor={`${emailInputId}-editor`}
                    className="text-base font-medium text-stone-950"
                  >
                    Editor (can vote, add notes, and submit listings)
                  </label>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    id={`${emailInputId}-viewer`}
                    type="radio"
                    name="collaboratorRole"
                    value="viewer"
                    checked={role === 'viewer'}
                    onChange={() => setRole('viewer')}
                    className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                  />
                  <label
                    htmlFor={`${emailInputId}-viewer`}
                    className="text-base font-medium text-stone-950"
                  >
                    Viewer (read-only access)
                  </label>
                </div>
              </div>
            </fieldset>

            <div className="flex items-center gap-2">
              <input
                id={digestNewId}
                type="checkbox"
                checked={digestSubscribed}
                onChange={(e) => setDigestSubscribed(e.target.checked)}
                className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
              />
              <label htmlFor={digestNewId} className="text-base font-medium text-stone-950">
                Send daily match summary emails after they sign in
              </label>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="tap-target rounded-xl bg-blue-900 px-6 py-3 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
            >
              {submitting ? 'Adding Collaborator…' : 'Add Collaborator'}
            </button>
          </form>
        </>
      ) : null}

      <ConfirmDialog
        open={pendingRemoval !== null}
        title="Remove collaborator?"
        description={
          pendingRemoval
            ? `Remove ${pendingRemoval.label} from this housing search? Any email voting links sent to them will stop working right away.`
            : ''
        }
        confirmLabel="Yes, remove"
        busy={pendingRemoval !== null && busyId === pendingRemoval.id}
        onCancel={() => setPendingRemoval(null)}
        onConfirm={() => {
          void confirmRemove();
        }}
      />
    </section>
  );
}
