import pg from "pg";

/** Creates a fresh test database (dropping the previous one) and migrates it. */
export async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://virallens:virallens@localhost:5433/virallens_test");
  const dbName = url.pathname.slice(1);
  const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: "/postgres" }).toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  process.env.DATABASE_URL = url.toString();
  const { migrate } = await import("../src/db/migrate.js");
  const { pool } = await import("../src/db/pool.js");
  await migrate(pool);
  await pool.end();
}
