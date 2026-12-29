import type { HealthResponse } from '@housing-scout/shared';
import { useEffect, useState } from 'react';

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/health')
      .then(async (res) => {
        const data = (await res.json()) as HealthResponse;
        if (active) setHealth(data);
      })
      .catch(() => {
        if (active) setError('Unable to reach server status.');
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <h1 className="text-4xl font-bold tracking-tight text-stone-950">Housing Scout</h1>
      <p className="mt-4 max-w-[65ch] text-lg text-stone-800">
        Affordable rental apartments, senior lotteries, and open waitlists organized in plain
        English.
      </p>
      <section
        aria-live="polite"
        className="mt-8 rounded-xl border-2 border-stone-300 bg-white p-6"
      >
        <h2 className="text-xl font-semibold text-stone-950">System Status</h2>
        {error ? (
          <p className="mt-2 text-lg font-medium text-red-900">{error}</p>
        ) : health ? (
          <p className="mt-2 text-lg font-medium text-emerald-900">
            Service: {health.status} — Database: {health.database}
          </p>
        ) : (
          <p className="mt-2 text-lg text-stone-700">Checking system status…</p>
        )}
      </section>
    </main>
  );
}
