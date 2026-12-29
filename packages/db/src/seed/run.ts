import { createDb, createPool } from '../client.js';
import { seedHudFy2026 } from './hud-fy2026.js';

async function main(): Promise<void> {
  const connectionString =
    process.env.DATABASE_URL ?? 'postgres://housing:housing@localhost:5432/housing_scout';
  const pool = createPool(connectionString);
  const db = createDb(pool);
  try {
    const count = await seedHudFy2026(db);
    console.log(`Seeded ${count} FY 2026 HUD income limit rows.`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
