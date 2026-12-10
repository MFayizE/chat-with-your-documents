import pg from "pg";
import { config } from "../config.js";

export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  max: 10,
  // Hosted Postgres (for example Neon) asks for sslmode=require; verify its certificate rather than trusting any.
  ssl: /sslmode=(require|verify-full)/.test(config.DATABASE_URL) ? { rejectUnauthorized: true } : undefined,
});

export type Db = pg.Pool | pg.PoolClient;

/** Run `fn` inside a transaction. Rolls back on any error. */
export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
