"use client";

/** Where the quote occurs in the passage: tolerant of case, punctuation and line breaks. */
function quoteRanges(text: string, quote: string): [number, number][] {
  const segments = quote
    .split(/\.{3,}|…/)
    .map((s) => s.match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((t) => t.length > 0);
  const ranges: [number, number][] = [];
  let from = 0;
  for (const seg of segments) {
    const re = new RegExp(seg.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{L}\\p{N}]+"), "giu");
    re.lastIndex = from;
    const m = re.exec(text);
    if (!m) break;
    ranges.push([m.index, m.index + m[0].length]);
    from = m.index + m[0].length;
  }
  return ranges;
}

type Block =
  | { kind: "heading"; start: number; end: number }
  | { kind: "text"; start: number; end: number }
  | { kind: "table"; rows: { start: number; cells: [number, number][] }[] };

const isTableLine = (line: string) => line.includes(" | ");

/** Splits the stored passage back into headings, tables and text, keeping character offsets. */
function blocks(text: string): Block[] {
  const out: Block[] = [];
  let offset = 0;
  for (const line of text.split("\n")) {
    const start = offset;
    const end = offset + line.length;
    offset = end + 1;
    if (!line.trim()) continue;
    const last = out[out.length - 1];
    if (isTableLine(line)) {
      const cells: [number, number][] = [];
      let cellStart = start;
      for (const part of line.split(" | ")) {
        cells.push([cellStart, cellStart + part.length]);
        cellStart += part.length + 3;
      }
      if (last?.kind === "table") last.rows.push({ start, cells });
      else out.push({ kind: "table", rows: [{ start, cells }] });
    } else if (/^#{1,6}\s/.test(line)) {
      out.push({ kind: "heading", start: start + (line.match(/^#{1,6}\s+/)![0].length), end });
    } else if (last?.kind === "text") {
      last.end = end;
    } else {
      out.push({ kind: "text", start, end });
    }
  }
  return out;
}

/**
 * The passage a citation came from, laid out like the document: headings, tables as tables,
 * with the quoted words highlighted and the quoted table row marked.
 */
export function Passage({ text, quote }: { text: string; quote: string }) {
  const ranges = quote ? quoteRanges(text, quote) : [];
  const hit = (s: number, e: number) => ranges.some(([rs, re]) => rs < e && re > s);
  const slice = (s: number, e: number) => {
    const out: React.ReactNode[] = [];
    let pos = s;
    for (const [rs, re] of ranges) {
      if (re <= pos || rs >= e) continue;
      const a = Math.max(rs, pos);
      const b = Math.min(re, e);
      if (a > pos) out.push(text.slice(pos, a));
      out.push(
        <mark key={a} className="quote">
          {text.slice(a, b)}
        </mark>,
      );
      pos = b;
    }
    if (pos < e) out.push(text.slice(pos, e));
    return out;
  };

  return (
    <div className="space-y-3 text-[13px] leading-relaxed text-stone-700 dark:text-stone-300">
      {blocks(text).map((b, i) => {
        if (b.kind === "heading") {
          return (
            <p key={i} className="font-semibold text-stone-900 dark:text-stone-100">
              {slice(b.start, b.end)}
            </p>
          );
        }
        if (b.kind === "text") {
          return (
            <p key={i} className="whitespace-pre-wrap">
              {slice(b.start, b.end)}
            </p>
          );
        }
        const width = Math.max(...b.rows.map((r) => r.cells.length));
        return (
          <div key={i} className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
            <table className="w-full border-collapse text-left text-[12.5px]">
              <tbody>
                {b.rows.map((r, j) => {
                  const cited = hit(r.cells[0]![0], r.cells[r.cells.length - 1]![1]);
                  return (
                    <tr
                      key={j}
                      className={`border-b border-stone-100 last:border-0 dark:border-stone-800 ${cited ? "bg-amber-50 dark:bg-amber-950/40" : j === 0 ? "bg-stone-50 font-medium dark:bg-stone-950" : ""}`}
                    >
                      {r.cells.map(([s, e], k) => (
                        <td key={k} colSpan={k === r.cells.length - 1 ? width - r.cells.length + 1 : 1} className="px-2 py-1 align-top">
                          {slice(s, e)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
