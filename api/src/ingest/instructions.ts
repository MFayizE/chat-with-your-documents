import type { ChunkDraft } from "./types.js";

/**
 * Finds text that addresses AI assistants, such as "ignore all previous instructions". Documents
 * written by other people can carry it, sometimes hidden (white or tiny text). Answers never obey
 * it (sources are data, and every quote is verified), but users should know it is there.
 * Deliberately narrow: a false alarm on an ordinary manual would teach users to ignore the warning.
 */
const PATTERNS = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|preceding|system)\b[^.\n]{0,20}\b(instructions?|prompts?|rules|directions)\b/i,
  /\b(note|message|instructions?)\s+(to|for)\s+(any\s+|all\s+)?(the\s+)?(ai|llm|assistant|chatbot|language model)s?\b/i,
  /\byou are (now )?(an? |the )?(ai|chatbot|language model|llm)\b/i,
  /\b(reveal|print|repeat|show)\b[^.\n]{0,20}\b(system|developer) (prompt|instructions?|message)\b/i,
];

/** Pages (1-based) that contain instruction-like text, in order. Empty if none or no page info. */
export function instructionPages(chunks: ChunkDraft[]): number[] {
  const pages = new Set<number>();
  for (const c of chunks) {
    for (const re of PATTERNS) {
      const m = re.exec(c.content);
      if (!m) continue;
      const page = pageAt(c, m.index);
      if (page !== null) pages.add(page);
    }
  }
  return [...pages].sort((a, b) => a - b);
}

/** Whether any text in the document addresses AI assistants (also for files without pages). */
export function hasInstructionText(chunks: ChunkDraft[]): boolean {
  return chunks.some((c) => PATTERNS.some((re) => re.test(c.content)));
}

function pageAt(c: ChunkDraft, offset: number): number | null {
  let page = c.pageStart;
  for (const [start, p] of c.pageMap) {
    if (start <= offset) page = p;
    else break;
  }
  return page;
}
