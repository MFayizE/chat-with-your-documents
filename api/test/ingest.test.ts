import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TARGET_CHARS, chunkDocument } from "../src/ingest/chunker.js";
import { detectKind, extract, textToBlocks } from "../src/ingest/extract.js";
import type { Page } from "../src/ingest/types.js";
import { quotePage } from "../src/rag/answer.js";

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../eval/fixtures/${name}`, import.meta.url)));

describe("PDF extraction", () => {
  it("keeps table rows together as cells", async () => {
    const data = fixture("acme-leave-policy-v1.pdf");
    const ex = await extract(detectKind("p.pdf", data), data, 100);
    const table = ex.pages[0]!.blocks.find((b) => b.kind === "table");
    expect(table).toBeDefined();
    expect(table!.kind === "table" && table!.rows).toContainEqual(["Annual leave", "18 days", "Accrues monthly from the joining date"]);
  });

  it("detects headings and keeps page numbers", async () => {
    const data = fixture("northwind-pricing-2026.pdf");
    const ex = await extract("pdf", data, 100);
    expect(ex.pageCount).toBe(2);
    const chunks = chunkDocument(ex.pages);
    const sla = chunks.find((c) => c.content.includes("service credit"));
    expect(sla?.section).toBe("Service level agreement");
    expect(sla?.pageStart).toBe(2);
  });

  it("traces a quote to the exact page when a table chunk spans two pages", async () => {
    const ex = await extract("pdf", fixture("northwind-pricing-2026.pdf"), 100);
    const page2Table = ex.pages[1]!.blocks.find((b) => b.kind === "table");
    expect(page2Table).toBeDefined();
    const firstRowOnPage2 = page2Table!.kind === "table" ? page2Table!.rows[0]!.join(" | ") : "";

    const chunk = chunkDocument(ex.pages).find((c) => c.content.includes(firstRowOnPage2))!;
    expect([chunk.pageStart, chunk.pageEnd]).toEqual([1, 2]);
    expect(quotePage(chunk, "Starter | India | 11.40 | 1")).toEqual({ start: 1, end: 1 });
    expect(quotePage(chunk, firstRowOnPage2)).toEqual({ start: 2, end: 2 });
    expect(quotePage(chunk, "Enterprise | UAE | 249.00 | 25")).toEqual({ start: 2, end: 2 });
  });

  it("refuses PDFs above the page limit", async () => {
    await expect(extract("pdf", fixture("northwind-pricing-2026.pdf"), 1)).rejects.toThrow(/limit is 1 pages/);
  });

  it("rejects unsupported files by content, not by name", () => {
    expect(() => detectKind("evil.pdf", Buffer.from("MZ\x90\x00binary"))).toThrow(/Unsupported/);
    expect(detectKind("notes.md", Buffer.from("# Hello"))).toBe("text");
  });
});

describe("chunker", () => {
  it("repeats the table header when a table is split across chunks and pages", () => {
    const header = ["Plan", "Region", "Price"];
    const rows = Array.from({ length: 120 }, (_, i) => [`Plan ${i}`, `Region ${i}`, `${i}.00`]);
    const pages: Page[] = [
      { number: 1, blocks: [{ kind: "heading", text: "Prices" }, { kind: "table", rows: [header, ...rows.slice(0, 60)] }] },
      { number: 2, blocks: [{ kind: "table", rows: rows.slice(60) }] }, // continues without a header
    ];
    const chunks = chunkDocument(pages);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.content).toContain("Plan | Region | Price");
      expect(c.content.length).toBeLessThanOrEqual(TARGET_CHARS + 50);
    }
    // No row is lost or split.
    const all = chunks.map((c) => c.content).join("\n");
    for (const r of rows) expect(all).toContain(r.join(" | "));
    expect(chunks.at(-1)!.pageEnd).toBe(2);
  });

  it("splits long paragraphs on sentences and overlaps text chunks", () => {
    const sentence = (i: number) => `Clause ${i} says the supplier must deliver item ${i} on time.`;
    const text = Array.from({ length: 80 }, (_, i) => sentence(i)).join(" ");
    const chunks = chunkDocument([{ number: 1, blocks: [{ kind: "text", text }] }]);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(TARGET_CHARS + 300);
    // Sentences are never cut in half.
    for (const c of chunks) expect(c.content.trim().endsWith(".")).toBe(true);
  });

  it("starts a new chunk at a heading once the current chunk has content", () => {
    const para = "x ".repeat(300).trim();
    const chunks = chunkDocument([
      { number: 1, blocks: [{ kind: "heading", text: "A" }, { kind: "text", text: para }, { kind: "heading", text: "B" }, { kind: "text", text: "Short." }] },
    ]);
    expect(chunks.map((c) => c.section)).toEqual(["A", "B"]);
  });

  it("parses markdown headings, lists and pipe tables", () => {
    const blocks = textToBlocks("# Title\n\nIntro line\nwraps here.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
    expect(blocks).toEqual([
      { kind: "heading", text: "Title" },
      { kind: "text", text: "Intro line wraps here." },
      { kind: "text", text: "- one" },
      { kind: "text", text: "- two" },
      { kind: "table", rows: [["a", "b"], ["1", "2"]] },
    ]);
  });
});
