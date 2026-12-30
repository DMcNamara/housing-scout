import type { HealthResponse } from '@housing-scout/shared';
import { useEffect, useState } from 'react';
import { LoginPage } from './components/LoginPage.js';
import { authClient } from './lib/auth-client.js';

interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const isLoginPath = typeof window !== 'undefined' && window.location.pathname === '/login';
  const urlError =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('error') : null;

  useEffect(() => {
    let active = true;
    fetch('/api/me', { credentials: 'include' })
      .then(async (res) => {
        if (!active) return;
        if (res.ok) {
          const data = (await res.json()) as { user: AuthUser };
          setUser(data.user);
        } else {
          setUser(null);
        }
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setAuthChecked(true);
      });

    fetch('/health')
      .then(async (res) => {
        const data = (await res.json()) as HealthResponse;
        if (active) setHealth(data);
      })
      .catch(() => {
        if (active) setHealthError('Unable to reach server status.');
      });

    return () => {
      active = false;
    };
  }, []);

  if (!authChecked) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-12">
        <p className="text-lg text-stone-900">Loading Housing Scout…</p>
      </main>
    );
  }

  if (isLoginPath || !user) {
    return <LoginPage errorCode={urlError} />;
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-4xl font-bold tracking-tight text-stone-950">Housing Scout</h1>
        <button
          type="button"
          onClick={() => {
            void authClient.signOut().then(() => {
              setUser(null);
            });
          }}
          className="tap-target rounded-xl border-2 border-stone-700 bg-white px-5 py-2 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          Sign Out
        </button>
      </div>
      <p className="mt-4 max-w-[65ch] text-lg text-stone-900">
        Signed in as <strong>{user.email}</strong>. Affordable rental apartments, senior lotteries,
        and open waitlists organized in plain English.
      </p>
      <section
        aria-live="polite"
        className="mt-8 rounded-xl border-2 border-stone-300 bg-white p-6"
      >
        <h2 className="text-xl font-semibold text-stone-950">System Status</h2>
        {healthError ? (
          <p className="mt-2 text-lg font-medium text-red-900">{healthError}</p>
        ) : health ? (
          <p className="mt-2 text-lg font-medium text-emerald-900">
            Service: {health.status} — Database: {health.database}
          </p>
        ) : (
          <p className="mt-2 text-lg text-stone-800">Checking system status…</p>
        )}
      </section>
    </main>
  );
}
