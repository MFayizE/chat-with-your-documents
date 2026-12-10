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
