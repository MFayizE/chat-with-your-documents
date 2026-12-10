import { createHash } from "node:crypto";
import { EMBEDDING_DIMENSIONS } from "../config.js";
import { normalize, type LlmProvider } from "./provider.js";

/** Bag-of-words hashed into a fixed-size vector, so lexical overlap gives cosine similarity. */
export function hashEmbed(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const h = createHash("md5").update(word).digest();
    v[h.readUInt32LE(0) % EMBEDDING_DIMENSIONS]! += 1;
  }
  return normalize(v);
}

type Handler = (req: Parameters<LlmProvider["generateJson"]>[0]) => unknown;

/**
 * Development only (FAKE_LLM=1, no API key): "answers" by quoting the source line with the most
 * word overlap with the question. Lets the UI and pipeline run offline. Never used in production.
 */
export function offlineProvider(): FakeProvider {
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  return new FakeProvider((req) => {
    if (req.schema.properties && "summary" in (req.schema.properties as object)) {
      return { summary: "Offline mode: no AI summary.", topics: [], questions: [] };
    }
    if (req.tier === "fast") return { question: req.prompt.split("Latest message: ")[1] ?? "" };
    const question = words(req.prompt.split("\nQuestion: ").pop() ?? "");
    let best: { source: number; line: string; score: number } | null = null;
    for (const m of req.prompt.matchAll(/<source id="(\d+)"[^>]*>\n([\s\S]*?)\n<\/source>/g)) {
      for (const line of m[2]!.split("\n")) {
        const score = [...words(line)].filter((w) => question.has(w)).length;
        if (line.length > 20 && (!best || score > best.score)) best = { source: Number(m[1]), line, score };
      }
    }
    if (!best || best.score < 2) return { answer_found: false, statements: [], missing: "" };
    return {
      answer_found: true,
      statements: [{ text: best.line.replace(/^#+\s*/, ""), format: "paragraph", citations: [{ source: best.source, quote: best.line }] }],
      missing: "",
    };
  });
}

/** Deterministic provider for tests. `respond` decides what the "model" returns. */
export class FakeProvider implements LlmProvider {
  constructor(public respond: Handler) {}
  async embedDocuments(texts: string[]) {
    return texts.map(hashEmbed);
  }
  async embedQuery(text: string) {
    return hashEmbed(text);
  }
  async generateJson(req: Parameters<LlmProvider["generateJson"]>[0]) {
    return this.respond(req);
  }
}
