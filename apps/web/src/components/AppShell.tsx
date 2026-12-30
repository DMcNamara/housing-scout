import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { AuthUser } from '../lib/api.js';

export interface AppShellProps {
  user: AuthUser;
  onSignOut: () => void;
  children: ReactNode;
}

export function AppShell({ user, onSignOut, children }: AppShellProps) {
  return (
    <div className="min-h-screen bg-stone-50 text-stone-950">
      <a
        href="#main-content"
        className="visually-hidden fixed left-4 top-4 z-50 rounded-xl bg-blue-900 px-5 py-3 text-lg font-semibold text-white focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
      >
        Skip to main content
      </a>

      <header className="border-b-2 border-stone-300 bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <nav aria-label="Primary" className="flex flex-wrap items-center gap-3">
            <Link
              to="/"
              className="tap-target inline-flex items-center rounded-xl px-3 py-2 text-xl font-bold tracking-tight text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            >
              Housing Scout
            </Link>
            <Link
              to="/hunts/new"
              className="tap-target inline-flex items-center rounded-xl border-2 border-blue-900 bg-white px-4 py-2 text-lg font-semibold text-blue-950 hover:bg-blue-50 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            >
              Start New Search
            </Link>
          </nav>

          <div className="flex flex-wrap items-center gap-3">
            <span className="text-base font-medium text-stone-800">{user.email}</span>
            <button
              type="button"
              onClick={onSignOut}
              className="tap-target rounded-xl border-2 border-stone-700 bg-white px-4 py-2 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            >
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main id="main-content" className="mx-auto max-w-4xl px-6 py-8">
        {children}
      </main>
    </div>
  );
}
