/**
 * Everything the app needs from a model provider. The rest of the code depends only on this,
 * so tests run against a deterministic fake and the provider can be swapped.
 */
export interface LlmProvider {
  /** Embeddings for chunks being indexed. Unit-length vectors, EMBEDDING_DIMENSIONS long. */
  embedDocuments(texts: string[]): Promise<number[][]>;
  /** Embedding for a search query. */
  embedQuery(text: string): Promise<number[]>;
  /** One JSON object that matches `schema` (a JSON Schema). Caller validates it again. */
  generateJson(req: {
    tier: "answer" | "fast";
    system: string;
    prompt: string;
    schema: Record<string, unknown>;
  }): Promise<unknown>;
}

/** The model provider is rate-limited, overloaded or unreachable: worth trying again later. */
export class ProviderUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ProviderUnavailableError";
  }
}

let current: LlmProvider | null = null;

export function setProvider(p: LlmProvider) {
  current = p;
}

export function provider(): LlmProvider {
  if (!current) throw new Error("LLM provider not configured");
  return current;
}

export function normalize(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}
