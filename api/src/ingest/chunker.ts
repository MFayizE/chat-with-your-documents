import type { Block, ChunkDraft, Page } from "./types.js";

/**
 * Structure-aware chunking.
 *
 * - Chunks follow headings: a new section starts a new chunk once the current one has content.
 * - Table rows are never split. When a table spills into the next chunk (or onto the next page),
 *   its header row is repeated, so "| Gold | 499 |" is never retrieved without knowing what
 *   the columns mean.
 * - Long paragraphs split on sentence boundaries; text chunks carry a short overlap.
 * - Each chunk keeps its page range and section heading for citations.
 */

export const TARGET_CHARS = 1400;
const HARD_MAX = 2000;
const OVERLAP_CHARS = 250;
const SECTION_BREAK_MIN = 400;

type Part = { text: string; page: number | null; type: "text" | "table" | "heading" };

export function chunkDocument(pages: Page[]): ChunkDraft[] {
  const chunks: ChunkDraft[] = [];
  let parts: Part[] = [];
  let len = 0;
  let section: string | null = null;
  let chunkSection: string | null = null;

  const flush = (withOverlap: boolean) => {
    if (!parts.length) return;
    const raw = parts.map((p) => p.text).join("\n");
    const lead = raw.length - raw.trimStart().length;
    const content = raw.trim();
    const nums = parts.map((p) => p.page).filter((n): n is number => n !== null);
    // Where each page starts inside `content`, so a quote can be traced to its exact page.
    const pageMap: [number, number][] = [];
    let offset = -lead;
    for (const p of parts) {
      if (p.page !== null && pageMap[pageMap.length - 1]?.[1] !== p.page) pageMap.push([Math.max(0, offset), p.page]);
      offset += p.text.length + 1;
    }
    if (content && parts.some((p) => p.type !== "heading")) {
      chunks.push({
        ordinal: chunks.length,
        pageStart: nums.length ? Math.min(...nums) : null,
        pageEnd: nums.length ? Math.max(...nums) : null,
        pageMap,
        section: chunkSection,
        kind: parts.some((p) => p.type === "table") ? "table" : "text",
        content,
      });
    }
    const last = parts[parts.length - 1];
    const tail = withOverlap && last?.type === "text" ? overlapTail(last.text) : null;
    parts = tail ? [{ text: tail, page: last!.page, type: "text" }] : [];
    len = tail ? tail.length + 1 : 0;
    chunkSection = section;
  };

  const add = (part: Part) => {
    if (len > 0 && len + part.text.length + 1 > TARGET_CHARS) {
      flush(part.type === "text" && parts[parts.length - 1]?.type === "text");
    }
    if (!parts.length) chunkSection = section;
    parts.push(part);
    len += part.text.length + 1;
  };

  // Header of the table that ended the previous page, for tables that continue across pages.
  let carryHeader: string[] | null = null;

  for (const page of pages) {
    page.blocks.forEach((block, i) => {
      if (block.kind === "heading") {
        carryHeader = null;
        if (len >= SECTION_BREAK_MIN) flush(false);
        section = block.text.slice(0, 200);
        if (!parts.length) chunkSection = section;
        add({ text: `## ${block.text}`, page: page.number, type: "heading" });
        return;
      }

      if (block.kind === "text") {
        carryHeader = null;
        for (const piece of splitLongText(block.text)) add({ text: piece, page: page.number, type: "text" });
        return;
      }

      // Table. A table that opens a page (after at most a running header) with the same column
      // count as the one that closed the previous page continues it and inherits its header. A
      // first row only counts as a header if it looks like one: repeating a data row into every
      // chunk would spread its figures where they do not belong.
      const rows = block.rows;
      const first = rows[0]!;
      const sameAsCarry = carryHeader !== null && first.join(" | ") === carryHeader.join(" | ");
      const continues =
        isRunningText(page.blocks.slice(0, i)) &&
        carryHeader !== null &&
        carryHeader.length === first.length &&
        (sameAsCarry || !looksLikeHeader(first));
      const header = continues ? carryHeader : looksLikeHeader(first) && rows.length > 1 ? first : null;
      const headerLine = header?.join(" | ") ?? null;
      if (continues && headerLine && len > 0 && !parts.some((p) => p.text === headerLine)) {
        add({ text: headerLine, page: page.number, type: "table" });
      }
      rows.forEach((row, r) => {
        const line = row.join(" | ");
        if (len > 0 && len + line.length + 1 > TARGET_CHARS) {
          flush(false);
          if (headerLine && line !== headerLine) add({ text: headerLine, page: page.number, type: "table" });
        }
        if (r === 0 && continues && line === headerLine && parts.some((p) => p.text === headerLine)) return;
        add({ text: line, page: page.number, type: "table" });
      });
      carryHeader = isRunningText(page.blocks.slice(i + 1)) ? header : null;
    });
  }
  flush(false);
  return chunks;
}

/** Nothing but short lines such as a running header, footer or page number ("Page 3 of 40"). */
function isRunningText(blocks: Block[]): boolean {
  return blocks.every((b) => b.kind === "text" && b.text.length <= 80);
}

/** A cell made of a figure: amounts, percentages, counts, dates written in digits. */
const NUMERIC_CELL = /^[\s$€£¥₹%()+\-–.,:/\d]*\d[\s$€£¥₹%()+\-–.,:/\d]*$/;

function looksLikeHeader(row: string[]): boolean {
  return row.every((c) => !NUMERIC_CELL.test(c.trim()));
}

const SENTENCE_END = /(?<=[.!?;])\s+(?=["'(\[]?[\p{Lu}\p{N}])/u;

/** Split text longer than the target on sentence boundaries (and on words if a sentence is huge). */
export function splitLongText(text: string): string[] {
  if (text.length <= TARGET_CHARS) return [text];
  const sentences = text.split(SENTENCE_END).flatMap((s) => (s.length > HARD_MAX ? splitWords(s) : [s]));
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length + 1 > TARGET_CHARS) {
      out.push(cur);
      cur = s;
    } else {
      cur = cur ? `${cur} ${s}` : s;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function splitWords(s: string): string[] {
  const words = s.split(/\s+/);
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    if (cur && cur.length + w.length + 1 > TARGET_CHARS) {
      out.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}

/** The last sentence(s) of a paragraph, up to OVERLAP_CHARS, to repeat at the next chunk's start. */
function overlapTail(text: string): string | null {
  if (text.length <= OVERLAP_CHARS) return text.length > 40 ? text : null;
  const sentences = text.split(SENTENCE_END);
  let tail = "";
  for (let i = sentences.length - 1; i >= 0; i--) {
    const next = tail ? `${sentences[i]} ${tail}` : sentences[i]!;
    if (next.length > OVERLAP_CHARS) break;
    tail = next;
  }
  return tail || null;
}
