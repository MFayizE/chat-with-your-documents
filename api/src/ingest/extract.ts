import mammoth from "mammoth";
import { parse, type HTMLElement } from "node-html-parser";
import { extractPdf } from "./extract-pdf.js";
import { type Block, type Extracted, UnsupportedDocumentError } from "./types.js";

export type FileKind = "pdf" | "docx" | "text";

export const MIME: Record<FileKind, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  text: "text/plain",
};

/**
 * Decide the file type from its bytes and extension. We never trust the browser's MIME type,
 * and we only accept formats we can actually parse well.
 */
export function detectKind(filename: string, data: Buffer): FileKind {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const head = data.subarray(0, 5).toString("latin1");
  if (head.startsWith("%PDF")) return "pdf";
  if (ext === "docx" && head.startsWith("PK")) return "docx";
  if (["txt", "md", "markdown"].includes(ext)) {
    decodeText(data);
    return "text";
  }
  throw new UnsupportedDocumentError("Unsupported file type. Upload a PDF, Word (.docx), text or Markdown file.");
}

/** Text files must be UTF-8 (a byte-order mark is fine). Other encodings are refused, not guessed. */
export function decodeText(data: Buffer): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new UnsupportedDocumentError("This text file is not UTF-8. Save it as UTF-8 and upload it again.");
  }
  if (text.includes("\u0000")) throw new UnsupportedDocumentError("This does not look like a text file.");
  return text.replace(/^\ufeff/, "");
}

// Control characters (pdf.js sometimes emits NUL) break storage and matching; tabs and newlines stay.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function clean(result: Extracted): Extracted {
  for (const page of result.pages) {
    for (const b of page.blocks) {
      if (b.kind === "table") b.rows = b.rows.map((r) => r.map((c) => c.replace(CONTROL, "")));
      else b.text = b.text.replace(CONTROL, "");
    }
  }
  return result;
}

export async function extract(kind: FileKind, data: Buffer, maxPages: number): Promise<Extracted> {
  let result: Extracted;
  if (kind === "pdf") result = await extractPdf(new Uint8Array(data), maxPages);
  else if (kind === "docx") result = await extractDocx(data);
  else result = { pages: [{ number: null, blocks: textToBlocks(decodeText(data)) }], pageCount: null, pagesWithoutText: [] };
  result = clean(result);

  const hasText = result.pages.some((p) => p.blocks.length > 0);
  if (!hasText) throw new UnsupportedDocumentError("This document has no readable text.");
  return result;
}

async function extractDocx(data: Buffer): Promise<Extracted> {
  const { value: raw } = await mammoth.convertToHtml({ buffer: data });
  // Paragraphs and line breaks inside table cells would otherwise run together ("Net 30Late fee").
  const html = raw.replace(/<br\s*\/?>/gi, " ").replace(/<\/p>/gi, "</p> ");
  const root = parse(html);
  const blocks: Block[] = [];
  const text = (el: HTMLElement) => el.textContent.replace(/\s+/g, " ").trim();

  for (const el of root.childNodes) {
    if (!(el instanceof Object) || !("tagName" in el) || !el.tagName) continue;
    const node = el as HTMLElement;
    const tag = node.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      const t = text(node);
      if (t) blocks.push({ kind: "heading", text: t });
    } else if (tag === "table") {
      const rows = node
        .querySelectorAll("tr")
        .map((tr) => tr.querySelectorAll("td, th").map(text))
        .filter((r) => r.some((c) => c));
      if (rows.length) blocks.push({ kind: "table", rows });
    } else if (tag === "ul" || tag === "ol") {
      for (const li of node.querySelectorAll("li")) {
        const t = text(li);
        if (t) blocks.push({ kind: "text", text: `- ${t}` });
      }
    } else {
      const t = text(node);
      if (t) blocks.push({ kind: "text", text: t });
    }
  }
  return { pages: [{ number: null, blocks }], pageCount: null, pagesWithoutText: [] };
}

/** Plain text and Markdown: headings (#), pipe tables, blank-line paragraphs. */
export function textToBlocks(src: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[][] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ kind: "text", text: para.join(" ").replace(/\s+/g, " ").trim() });
    para = [];
  };
  const flushTable = () => {
    if (table.length) blocks.push({ kind: "table", rows: table });
    table = [];
  };
  for (const raw of src.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (/^\|.*\|$/.test(line)) {
      flushPara();
      if (/^\|[\s:|-]+\|$/.test(line)) continue; // markdown separator row
      table.push(line.slice(1, -1).split("|").map((c) => c.trim()));
      continue;
    }
    flushTable();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flushPara();
      blocks.push({ kind: "heading", text: heading[1]!.trim() });
    } else if (!line) {
      flushPara();
    } else if (/^([-*+]|\d+[.)])\s+/.test(line)) {
      flushPara();
      blocks.push({ kind: "text", text: line });
    } else {
      para.push(line);
    }
  }
  flushTable();
  flushPara();
  return blocks;
}
