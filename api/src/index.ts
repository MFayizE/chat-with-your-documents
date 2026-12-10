import { createApp } from "./app.js";
import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { pool } from "./db/pool.js";
import { startWorker, stopWorker } from "./ingest/worker.js";
import { offlineProvider } from "./llm/fake.js";
import { GeminiProvider } from "./llm/gemini.js";
import { setProvider } from "./llm/provider.js";
import { log } from "./log.js";

if (config.GEMINI_API_KEY) {
  setProvider(new GeminiProvider(config.GEMINI_API_KEY));
} else if (config.NODE_ENV !== "production" && process.env.FAKE_LLM === "1") {
  log.warn("FAKE_LLM=1: using the offline stand-in model. Answers are naive line matches.");
  setProvider(offlineProvider());
} else {
  console.error("GEMINI_API_KEY is not set. Copy .env.example to .env and add your key.");
  process.exit(1);
}

const applied = await migrate();
if (applied.length) log.info("migrations applied", { applied });

await startWorker();
const server = createApp().listen(config.PORT, () => {
  log.info("api listening", { port: config.PORT, answerModel: config.ANSWER_MODEL, embeddingModel: config.EMBEDDING_MODEL });
});

const shutdown = () => {
  stopWorker();
  server.close(() => void pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
