import { defineConfig } from "@playwright/test";

/**
 * Browser end-to-end tests: the real web app and API, a separate database, and the offline
 * stand-in model (FAKE_LLM=1), so runs are fast, free and repeatable. Answer quality with the
 * real model is measured by `npm run eval` instead.
 *
 * Needs Postgres from `npm run db`. Uses the installed Edge by default; set E2E_CHANNEL=chrome,
 * or E2E_CHANNEL=chromium after `npx playwright install chromium`.
 */
const API_PORT = 4100;
const WEB_PORT = 3100;
const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgres://virallens:virallens@localhost:5433/virallens_e2e";
const channel = process.env.E2E_CHANNEL ?? "msedge";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    ...(channel === "chromium" ? {} : { channel }),
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "node e2e/reset-db.mjs && npx tsx api/src/index.ts",
      url: `http://localhost:${API_PORT}/api/health`,
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        PORT: String(API_PORT),
        DATABASE_URL,
        APP_ORIGIN: `http://localhost:${WEB_PORT}`,
        GEMINI_API_KEY: "",
        FAKE_LLM: "1",
        NODE_ENV: "development",
      },
    },
    {
      command: `npx next dev --port ${WEB_PORT}`,
      cwd: "web",
      url: `http://localhost:${WEB_PORT}/login`,
      timeout: 120_000,
      reuseExistingServer: false,
      env: { API_URL: `http://localhost:${API_PORT}`, NEXT_DIST_DIR: ".next-e2e" },
    },
  ],
});
