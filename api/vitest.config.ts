import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    env: {
      NODE_ENV: "test",
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://virallens:virallens@localhost:5433/virallens_test",
      APP_ORIGIN: "http://localhost:3000",
    },
    fileParallelism: false,
    testTimeout: 20000,
  },
});
