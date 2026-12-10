import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default("postgres://virallens:virallens@localhost:5433/virallens"),
  // The browser origin allowed to make state-changing requests (CSRF check).
  APP_ORIGIN: z.string().default("http://localhost:3000"),
  GEMINI_API_KEY: z.string().optional(),
  // Picked with `npm run eval`: same pass rate as gemini-3.8-flash on our cases at a fraction
  // of the latency, and 3.8 returned 503 "high demand" during testing. See README.
  ANSWER_MODEL: z.string().default("gemini-3.6-flash"),
  ANSWER_FALLBACK_MODEL: z.string().default("gemini-3.5-flash-lite"),
  // Thinking level for the answer model: "low", "medium" or "high". Empty = model default.
  ANSWER_THINKING: z.string().default("low"),
  FAST_MODEL: z.string().default("gemini-3.5-flash-lite"),
  EMBEDDING_MODEL: z.string().default("gemini-embedding-001"),
  // Per-user limits so one account cannot burn the whole API budget.
  MAX_FILE_MB: z.coerce.number().default(25),
  MAX_PAGES: z.coerce.number().default(600),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().default(50),
  MAX_QUESTIONS_PER_DAY: z.coerce.number().default(200),
  MAX_QUESTIONS_PER_MINUTE: z.coerce.number().default(15),
  // Proxy hops in front of the API whose X-Forwarded-For entries are trusted for the client IP
  // (per-IP rate limits). 0 trusts none. The Next.js proxy passes the browser's own header through
  // unchanged, so a number that is too high lets a client pick its IP. Set it only when every hop
  // counted appends the address it saw.
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
});

export type Config = z.infer<typeof schema>;

export const config: Config = schema.parse(process.env);

export const EMBEDDING_DIMENSIONS = 1536;
