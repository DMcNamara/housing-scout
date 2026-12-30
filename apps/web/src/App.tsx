import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { LoginPage } from './components/LoginPage.js';
import { type AuthUser, fetchCurrentUser } from './lib/api.js';
import { authClient } from './lib/auth-client.js';
import { createAppRouter } from './router.js';

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const queryClient = useMemo(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: 1,
          },
        },
      }),
    [],
  );

  const isLoginPath = typeof window !== 'undefined' && window.location.pathname === '/login';
  const urlError =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('error') : null;

  useEffect(() => {
    let active = true;
    fetchCurrentUser()
      .then((found) => {
        if (active) setUser(found);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setAuthChecked(true);
      });

    return () => {
      active = false;
    };
  }, []);

  const router = useMemo(() => {
    if (!user) return null;
    return createAppRouter({
      user,
      onSignOut: () => {
        void authClient.signOut().then(() => {
          queryClient.clear();
          setUser(null);
        });
      },
    });
  }, [user, queryClient]);

  if (!authChecked) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-12">
        <p className="text-lg text-stone-900">Loading Housing Scout…</p>
      </main>
    );
  }

  if (isLoginPath || !user || !router) {
    return <LoginPage errorCode={urlError} />;
  }

  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
