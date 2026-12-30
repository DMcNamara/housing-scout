import { useState } from 'react';
import { authClient } from '../lib/auth-client.js';

export interface LoginPageProps {
  errorCode?: string | null;
  onGoogleSignIn?: () => Promise<void>;
}

const INVITE_REQUIRED_COPY =
  'Housing Scout is invite-only. Ask the search owner to add your Google email address.';

export function LoginPage({ errorCode, onGoogleSignIn }: LoginPageProps) {
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const activeError =
    localError ??
    (errorCode === 'INVITE_REQUIRED' || errorCode === 'FORBIDDEN'
      ? INVITE_REQUIRED_COPY
      : errorCode
        ? 'We could not sign you in. Please try again.'
        : null);

  async function handleSignIn() {
    setLocalError(null);
    setSubmitting(true);
    try {
      if (onGoogleSignIn) {
        await onGoogleSignIn();
      } else {
        await authClient.signIn.social({
          provider: 'google',
          callbackURL: typeof window !== 'undefined' ? `${window.location.origin}/` : '/',
        });
      }
    } catch {
      setLocalError('Unable to start Google sign-in. Please try again in a moment.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center px-6 py-12">
      <div className="rounded-2xl border-2 border-stone-300 bg-white p-8 shadow-sm">
        <h1 className="text-3xl font-bold tracking-tight text-stone-950">Housing Scout</h1>
        <p className="mt-4 max-w-[65ch] text-lg leading-relaxed text-stone-900">
          Sign in with your Google account to view your affordable housing search and daily matches.
        </p>

        {activeError ? (
          <div
            role="alert"
            className="mt-6 rounded-xl border-2 border-red-800 bg-red-50 p-4 text-lg font-medium text-red-950"
          >
            {activeError}
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => {
            void handleSignIn();
          }}
          disabled={submitting}
          className="tap-target mt-8 flex min-h-[56px] w-full items-center justify-center rounded-xl bg-blue-900 px-6 py-4 text-lg font-semibold text-white transition hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-70"
        >
          {submitting ? 'Opening Google Sign-In…' : 'Continue with Google'}
        </button>

        <p className="mt-6 text-base leading-relaxed text-stone-800">
          Access is by invitation only. You do not need a separate Housing Scout password.
        </p>
      </div>
    </main>
  );
}
