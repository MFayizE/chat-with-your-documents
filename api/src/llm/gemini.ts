import { GoogleGenAI, type ThinkingLevel } from "@google/genai";
import { EMBEDDING_DIMENSIONS, config } from "../config.js";
import { log } from "../log.js";
import { normalize, ProviderUnavailableError, type LlmProvider } from "./provider.js";

const EMBED_BATCH = 100;

function isRetryable(err: unknown): boolean {
  if (err instanceof ProviderUnavailableError) return true;
  const msg = String((err as Error)?.message ?? err);
  return /\b(429|500|502|503|504)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|overloaded|fetch failed|ECONNRESET/i.test(msg);
}

async function withRetry<T>(what: string, fn: () => Promise<T>, attempts = 6): Promise<T> {
  let delay = 1000;
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRetryable(err)) throw err;
      if (i >= attempts) throw new ProviderUnavailableError(`Gemini unavailable: ${String((err as Error)?.message).slice(0, 200)}`, { cause: err });
      log.warn("gemini retry", { what, attempt: i, error: String((err as Error)?.message).slice(0, 200) });
      await new Promise((r) => setTimeout(r, delay + Math.random() * 250));
      delay *= 2;
    }
  }
}

export class GeminiProvider implements LlmProvider {
  private ai: GoogleGenAI;

  constructor(apiKey: string) {
    this.ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 90_000 } });
  }

  private async embed(texts: string[], taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY", attempts = 6) {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH);
      const res = await withRetry(
        "embed",
        () =>
          this.ai.models.embedContent({
            model: config.EMBEDDING_MODEL,
            contents: batch,
            config: { taskType, outputDimensionality: EMBEDDING_DIMENSIONS },
          }),
        attempts,
      );
      const vectors = res.embeddings?.map((e) => e.values ?? []) ?? [];
      if (vectors.length !== batch.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
        throw new Error(`Embedding response had ${vectors.length} vectors for ${batch.length} inputs`);
      }
      // gemini-embedding-001 only returns unit vectors at 3072 dims; reduced sizes must be normalized.
      out.push(...vectors.map(normalize));
    }
    return out;
  }

  embedDocuments(texts: string[]) {
    return this.embed(texts, "RETRIEVAL_DOCUMENT");
  }

  async embedQuery(text: string) {
    // Someone is waiting: give up after one quick retry. Search then falls back to keywords.
    const [v] = await this.embed([text], "RETRIEVAL_QUERY", 2);
    return v!;
  }

  async generateJson(req: Parameters<LlmProvider["generateJson"]>[0]) {
    // Answers fall back to a second model when the first is overloaded (Gemini returns 503
    // "high demand" at peak times). The fallback's output goes through the same verification.
    const models =
      req.tier === "answer"
        ? [...new Set([config.ANSWER_MODEL, config.ANSWER_FALLBACK_MODEL].filter(Boolean))]
        : [config.FAST_MODEL];
    let lastErr: unknown;
    for (const [i, model] of models.entries()) {
      const isLast = i === models.length - 1;
      try {
        const res = await withRetry(
          "generate",
          () =>
            this.ai.models.generateContent({
              model,
              contents: [{ role: "user", parts: [{ text: req.prompt }] }],
              config: {
                systemInstruction: req.system,
                temperature: 0,
                responseMimeType: "application/json",
                responseJsonSchema: req.schema,
                ...(req.tier === "answer" && i === 0 && config.ANSWER_THINKING
                  ? { thinkingConfig: { thinkingLevel: config.ANSWER_THINKING.toUpperCase() as ThinkingLevel } }
                  : {}),
              },
            }),
          isLast ? 4 : 2,
        );
        const text = res.text;
        if (!text) throw new Error(`Empty response from ${model} (finish: ${res.candidates?.[0]?.finishReason})`);
        return JSON.parse(text) as unknown;
      } catch (err) {
        lastErr = err;
        if (isLast || !isRetryable(err)) throw err;
        log.warn("answer model unavailable, falling back", { from: model, to: models[i + 1] });
      }
    }
    throw lastErr;
  }
}
