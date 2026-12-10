import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { type Block, type Extracted, type Page, UnsupportedDocumentError } from "./types.js";

/**
 * Layout-aware PDF text extraction.
 *
 * pdf.js gives positioned text runs, not lines or tables. We rebuild lines from the runs'
 * baselines, split a line into cells wherever there is a wide horizontal gap, and treat runs
 * of multi-cell lines as tables. That keeps "Plan | Price | Seats" rows intact instead of
 * flattening them into a word soup, which is what plain text extraction does to tables.
 */

type Run = { str: string; x: number; y: number; w: number; size: number };
type Line = { y: number; size: number; cells: string[]; cellXs: number[]; text: string };

const MIN_PAGE_CHARS = 20;

export async function extractPdf(data: Uint8Array, maxPages: number): Promise<Extracted> {
  const task = getDocument({ data, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;

  try {
    if (doc.numPages > maxPages) {
      throw new UnsupportedDocumentError(
        `This PDF has ${doc.numPages} pages. The limit is ${maxPages} pages per document.`,
      );
    }
    const pages: Page[] = [];
    const pagesWithoutText: number[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const runs: Run[] = [];
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const [a, b, c, d, x, y] = item.transform as number[];
        const size = Math.hypot(c ?? 0, d ?? 0) || Math.hypot(a ?? 0, b ?? 0) || item.height || 10;
        runs.push({ str: item.str, x: x ?? 0, y: y ?? 0, w: item.width, size });
      }
      page.cleanup();
      const lines = buildLines(runs);
      const blocks = buildBlocks(lines);
      const chars = lines.reduce((s, l) => s + l.text.length, 0);
      if (chars < MIN_PAGE_CHARS) pagesWithoutText.push(n);
      pages.push({ number: n, blocks });
    }
    if (pagesWithoutText.length === doc.numPages) {
      throw new UnsupportedDocumentError(
        "No text could be read from this PDF. It looks like a scanned image; scanned PDFs are not supported yet.",
      );
    }
    return { pages, pageCount: doc.numPages, pagesWithoutText };
  } finally {
    await task.destroy();
  }
}

/** Group runs into lines by baseline, then join runs into cells by horizontal gaps. */
export function buildLines(runs: Run[]): Line[] {
  const sorted = [...runs].sort((p, q) => q.y - p.y || p.x - q.x);
  const groups: Run[][] = [];
  for (const run of sorted) {
    const last = groups[groups.length - 1];
    const ref = last?.[0];
    if (last && ref && Math.abs(ref.y - run.y) <= Math.max(2, 0.45 * Math.min(ref.size, run.size))) {
      last.push(run);
    } else {
      groups.push([run]);
    }
  }

  return groups.map((g) => {
    g.sort((p, q) => p.x - q.x);
    const size = Math.max(...g.map((r) => r.size));
    const cells: string[] = [];
    const cellXs: number[] = [];
    let cell = "";
    let prev: Run | undefined;
    for (const run of g) {
      if (!prev) {
        cell = run.str;
        cellXs.push(run.x);
      } else {
        const gap = run.x - (prev.x + prev.w);
        const charW = prev.str.length ? prev.w / prev.str.length : prev.size * 0.5;
        if (gap > Math.max(charW * 2.5, prev.size * 1.1)) {
          cells.push(cell.trim());
          cell = run.str;
          cellXs.push(run.x);
        } else if (gap > charW * 0.2 && !cell.endsWith(" ") && !run.str.startsWith(" ")) {
          cell += " " + run.str;
        } else {
          cell += run.str;
        }
      }
      prev = run;
    }
    cells.push(cell.trim());
    const clean = cells.map((c) => c.replace(/\s+/g, " ")).filter((c) => c.length > 0);
    return { y: g[0]!.y, size, cells: clean, cellXs, text: clean.join(" ") };
  });
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** Turn lines into headings, paragraphs and tables. */
export function buildBlocks(lines: Line[]): Block[] {
  if (!lines.length) return [];
  const body = median(lines.flatMap((l) => Array(Math.max(1, l.text.length)).fill(l.size)));
  const lineGap = median(lines.slice(1).map((l, i) => lines[i]!.y - l.y).filter((g) => g > 0)) || body * 1.2;

  // Two-column page layouts look like a 2-cell "table" on every line. Detect and unfold them.
  const twoCell = lines.filter((l) => l.cells.length === 2);
  const isTwoColumn =
    twoCell.length >= 8 &&
    twoCell.length / lines.length > 0.6 &&
    median(twoCell.flatMap((l) => l.cells.map((c) => c.length))) > 35;
  if (isTwoColumn) {
    const left = lines.map((l) => ({ ...l, cells: [l.cells[0] ?? ""], text: l.cells[0] ?? "" }));
    const right = lines
      .filter((l) => l.cells.length === 2)
      .map((l) => ({ ...l, cells: [l.cells[1]!], text: l.cells[1]! }));
    return [...buildBlocks(left.filter((l) => l.text)), ...buildBlocks(right)];
  }

  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[][] = [];
  let prevY: number | null = null;

  const flushPara = () => {
    if (para.length) blocks.push({ kind: "text", text: joinParagraph(para) });
    para = [];
  };
  const flushTable = () => {
    if (table.length >= 2) blocks.push({ kind: "table", rows: table });
    else if (table.length === 1) para.push(table[0]!.join(" "));
    table = [];
  };

  for (const line of lines) {
    const gap = prevY === null ? 0 : prevY - line.y;
    prevY = line.y;
    const isTable = line.cells.length >= 2;
    const isHeading =
      !isTable && line.size >= body * 1.15 && line.text.length <= 120 && /\p{L}/u.test(line.text);

    if (isTable) {
      flushPara();
      table.push(line.cells);
      continue;
    }
    flushTable();
    if (isHeading) {
      flushPara();
      const last = blocks[blocks.length - 1];
      // Headings that wrap onto two lines arrive as two heading lines.
      if (last?.kind === "heading" && gap < lineGap * 1.6) last.text += " " + line.text;
      else blocks.push({ kind: "heading", text: line.text });
      continue;
    }
    if (gap > lineGap * 1.6) flushPara();
    para.push(line.text);
  }
  flushTable();
  flushPara();
  return blocks;
}

/** Join wrapped lines, repairing end-of-line hyphenation ("termi-" + "nation"). */
function joinParagraph(lines: string[]): string {
  let out = "";
  for (const line of lines) {
    if (!out) out = line;
    else if (/[a-z]-$/.test(out) && /^[a-z]/.test(line)) out = out.slice(0, -1) + line;
    else out += " " + line;
  }
  return out;
}
