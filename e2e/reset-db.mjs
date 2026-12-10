// Recreates the end-to-end test database before the API starts. Never touches the dev database.
import pg from "pg";

const url = new URL(process.env.DATABASE_URL ?? "");
const name = url.pathname.slice(1);
if (!/_e2e$/.test(name)) {
  console.error(`Refusing to reset "${name}": the e2e database name must end in _e2e.`);
  process.exit(1);
}
const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: "/postgres" }).toString() });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
await admin.query(`CREATE DATABASE "${name}"`);
await admin.end();
console.log(`Reset ${name}`);
