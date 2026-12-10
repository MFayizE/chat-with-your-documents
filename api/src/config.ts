import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default("postgres://virallens:virallens@localhost:5433/virallens"),
  // The browser origin allowed to make state-changing requests (CSRF check).
  APP_ORIGIN: z.string().default("http://localhost:3000"),
  GEMINI_API_KEY: z.string().optional(),
  ANSWER_MODEL: z.string().default("gemini-3.8-flash"),
  FAST_MODEL: z.string().default("gemini-3.5-flash-lite"),
  EMBEDDING_MODEL: z.string().default("gemini-embedding-001"),
  // Per-user limits so one account cannot burn the whole API budget.
  MAX_FILE_MB: z.coerce.number().default(25),
  MAX_PAGES: z.coerce.number().default(600),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().default(50),
  MAX_QUESTIONS_PER_DAY: z.coerce.number().default(200),
});

export type Config = z.infer<typeof schema>;

export const config: Config = schema.parse(process.env);

export const EMBEDDING_DIMENSIONS = 1536;
