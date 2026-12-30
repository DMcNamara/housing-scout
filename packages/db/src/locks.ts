import type pg from 'pg';
import type { Database } from './client.js';

export type AdvisoryLockResult<T> = { acquired: true; result: T } | { acquired: false };

/**
 * Runs `fn` while holding a PostgreSQL session-scoped per-hunt advisory lock
 * (`pg_try_advisory_lock(hashtext(huntId))`).
 *
 * Uses a single dedicated `pg.PoolClient` checked out for the full duration of
 * lock acquisition, execution, and unlock — never pooled `db.execute(...)`.
 */
export async function withHuntAdvisoryLock<T>(
  db: Database,
  huntId: string,
  fn: () => Promise<T>,
): Promise<AdvisoryLockResult<T>> {
  const candidate = (db as Database & { $client?: unknown }).$client;
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    !('connect' in candidate) ||
    typeof (candidate as { connect?: unknown }).connect !== 'function'
  ) {
    throw new Error(
      'withHuntAdvisoryLock requires a PostgreSQL pool-backed Drizzle client ($client.connect).',
    );
  }

  const pool = candidate as pg.Pool;
  const lockConn = await pool.connect();
  let acquired = false;
  let connError: Error | undefined;
  let unlockError: Error | undefined;
  const onClientError = (err: Error) => {
    connError = err;
  };
  // pg-pool removes its idle 'error' listener at checkout; attach one while checked out
  // so a dropped backend connection never becomes an uncaught exception.
  lockConn.on('error', onClientError);

  try {
    const res = await lockConn.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
      [huntId],
    );
    acquired = res.rows[0]?.locked === true;
    if (!acquired) {
      return { acquired: false };
    }

    const result = await fn();
    return { acquired: true, result };
  } finally {
    if (acquired && !connError) {
      try {
        await lockConn.query('SELECT pg_advisory_unlock(hashtext($1))', [huntId]);
      } catch (err) {
        unlockError = err instanceof Error ? err : new Error(String(err));
      }
    }
    lockConn.removeListener('error', onClientError);
    // Destroy dropped or failed-unlock clients instead of returning a broken/locked session.
    lockConn.release(connError ?? unlockError);
  }
}
