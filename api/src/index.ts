import { createApp } from "./app.js";
import { TOO_LARGE, declaredTooLarge } from "./documents/routes.js";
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
const app = createApp();
const server = app.listen(config.PORT, () => {
  log.info("api listening", { port: config.PORT, answerModel: config.ANSWER_MODEL, embeddingModel: config.EMBEDDING_MODEL });
});
// The web server proxies every request here over pooled keep-alive connections. With Node's
// default keepAliveTimeout (5 s), a request the proxy sends on an idle socket just as this server
// closes it fails with ECONNRESET, which the user sees as a 500 (for example an upload a few
// seconds after signing in). Keep idle sockets open longer than the proxy does, so it closes first.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

// Clients that send "Expect: 100-continue" (curl, many SDKs) wait for a go-ahead before sending the
// body. Refuse an oversized upload at that point, so its bytes are never sent.
server.on("checkContinue", (req, res) => {
  if (declaredTooLarge(req)) {
    res.writeHead(413, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
    res.end(JSON.stringify({ error: TOO_LARGE }));
    return;
  }
  res.writeContinue();
  app(req, res);
});

const shutdown = () => {
  stopWorker();
  server.close(() => void pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
