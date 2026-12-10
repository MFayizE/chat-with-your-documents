export type Block =
  | { kind: "heading"; text: string }
  | { kind: "text"; text: string }
  | { kind: "table"; rows: string[][] };

export type Page = {
  /** 1-based page number, or null for formats without pages (DOCX, text). */
  number: number | null;
  blocks: Block[];
};

export type Extracted = {
  pages: Page[];
  pageCount: number | null;
  /** Pages that had no extractable text (likely scanned images). */
  pagesWithoutText: number[];
};

export type ChunkDraft = {
  ordinal: number;
  pageStart: number | null;
  pageEnd: number | null;
  /** [character offset in content, page number] at each page change. */
  pageMap: [number, number][];
  section: string | null;
  kind: "text" | "table";
  content: string;
};

export class UnsupportedDocumentError extends Error {}
