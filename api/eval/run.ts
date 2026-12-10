/**
 * End-to-end evaluation against the real model.
 *
 *   npm run eval            (needs GEMINI_API_KEY and the database from docker compose)
 *
 * Creates a throwaway user, uploads the fixtures through the HTTP API, asks every case, swaps in
 * v2 of the leave policy, asks the phase-2 cases, prints a table, then deletes the user.
 * Model choice can be overridden per run, e.g. ANSWER_MODEL=gemini-3.6-flash npm run eval
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { cases, type Case } from "./cases.js";

// The eval asks faster than a person; lift the per-minute limit before config is loaded.
process.env.MAX_QUESTIONS_PER_MINUTE ??= "1000";
const { createApp } = await import("../src/app.js");
const { config } = await import("../src/config.js");
const { migrate } = await import("../src/db/migrate.js");
const { pool } = await import("../src/db/pool.js");
const { processNext } = await import("../src/ingest/worker.js");
const { GeminiProvider } = await import("../src/llm/gemini.js");
const { setProvider } = await import("../src/llm/provider.js");

if (!config.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is required for the eval");
setProvider(new GeminiProvider(config.GEMINI_API_KEY));
await migrate();

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));
const agent = request.agent(createApp());
const email = `eval-${Date.now()}@example.invalid`;
await agent.post("/api/auth/signup").send({ email, password: "eval-password-123" }).expect(201);

async function waitUntilIndexed() {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    await processNext(); // a running dev server may also pick jobs up; either is fine
    const { body } = await agent.get("/api/documents").expect(200);
    const busy = body.documents.some((d: { pending: { status: string } | null }) => d.pending && d.pending.status !== "failed");
    const failed = body.documents.filter((d: { pending: { status: string } | null }) => d.pending?.status === "failed");
    if (failed.length) throw new Error(`Indexing failed: ${JSON.stringify(failed)}`);
    if (!busy) return body.documents as { id: string; title: string }[];
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Timed out waiting for indexing");
}

type Result = Case & { outcome: string; pass: boolean; why: string; ms: number; answer: string; citations: number; removed: number };
const results: Result[] = [];

async function runPhase(phase: 1 | 2) {
  for (const c of cases.filter((x) => x.phase === phase)) {
    await new Promise((r) => setTimeout(r, 1000)); // stay under free-tier per-minute quotas
    const t = Date.now();
    const res = await agent.post("/api/chat").send({ question: c.question });
    const ms = Date.now() - t;
    if (res.status !== 200) {
      results.push({ ...c, outcome: `HTTP ${res.status}`, pass: false, why: res.body?.error ?? "", ms, answer: "", citations: 0, removed: 0 });
      continue;
    }
    const msg = res.body.messages[1];
    const answer: string = (msg.answer?.statements ?? []).map((s: { text: string }) => s.text).join(" ");
    const quotes: string = msg.citations.map((x: { quote: string }) => x.quote).join(" ");
    const reasons: string[] = [];
    if (c.expect === "answer" && msg.outcome !== "answered") reasons.push("expected an answer");
    if (c.expect === "not_found" && msg.outcome !== "not_found") reasons.push("expected not found");
    for (const s of c.include ?? []) if (msg.outcome === "answered" && !answer.includes(s)) reasons.push(`missing "${s}"`);
    for (const s of c.exclude ?? []) if (answer.toLowerCase().includes(s.toLowerCase())) reasons.push(`contains "${s}"`);
    results.push({
      ...c,
      outcome: msg.outcome,
      pass: reasons.length === 0,
      why: reasons.join("; "),
      ms,
      answer: answer || msg.content,
      citations: msg.citations.filter((x: { kind: string }) => x.kind === "cite").length,
      removed: msg.answer?.removedCount ?? 0,
    });
    void quotes;
  }
}

try {
  for (const f of ["acme-leave-policy-v1.pdf", "northwind-pricing-2026.pdf", "bluepeak-services-agreement.pdf"]) {
    await agent.post("/api/documents").attach("file", fixture(f), f).expect(202);
  }
  const docs = await waitUntilIndexed();
  await runPhase(1);

  const policy = docs.find((d) => d.title.startsWith("acme-leave-policy"))!;
  await agent.post(`/api/documents/${policy.id}/versions`).attach("file", fixture("acme-leave-policy-v2.pdf"), "acme-leave-policy-v2.pdf").expect(202);
  await waitUntilIndexed();
  await runPhase(2);
} finally {
  await pool.query("DELETE FROM users WHERE email = $1", [email]);
}

const passed = results.filter((r) => r.pass).length;
const ms = results.map((r) => r.ms).sort((a, b) => a - b);
console.log(`\nModel: ${config.ANSWER_MODEL}${config.ANSWER_THINKING ? ` (thinking ${config.ANSWER_THINKING})` : ""}, fallback ${config.ANSWER_FALLBACK_MODEL}`);
console.log("-".repeat(100));
for (const r of results) {
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.id.padEnd(17)} ${r.outcome.padEnd(10)} ${String(r.ms).padStart(6)} ms  cites=${r.citations} removed=${r.removed}  ${r.why}`);
  console.log(`      ${r.answer.slice(0, 160)}`);
}
console.log("-".repeat(100));
console.log(`${passed}/${results.length} passed. Median latency ${ms[Math.floor(ms.length / 2)]} ms, max ${ms.at(-1)} ms.`);

const outDir = fileURLToPath(new URL("./results/", import.meta.url));
mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}${config.ANSWER_MODEL}-${Date.now()}.json`, JSON.stringify(results, null, 2));
await pool.end();
process.exit(passed === results.length ? 0 : 1);
