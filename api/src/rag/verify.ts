/**
 * Deterministic checks on model output. The model is asked to support every statement with a
 * verbatim quote from a numbered source; nothing it says is shown unless these checks pass.
 *
 * 1. Quote check: each quote must appear in the cited chunk, compared token by token after
 *    normalizing case, Unicode forms, quotes/dashes and table pipes. A statement keeps only its
 *    verified citations and is dropped if none remain.
 * 2. Number check: every number in a statement must appear in the chunks it cites (digits or a
 *    spelled-out number). Wrong amounts, dates and percentages are the most expensive errors
 *    in contracts and reports, and a real quote next to a wrong number would otherwise pass.
 *
 * What this does NOT prove: that the statement is a faithful reading of the quote. The UI
 * therefore shows the quotes next to the answer. See README "Risks".
 */

export const MIN_QUOTE_TOKENS = 3;

export function tokens(s: string): string[] {
  return (
    s
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[­​-‍﻿]/g, "") // soft hyphen, zero-width chars
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** True if every "..."-separated segment of the quote occurs, in order, in the source. */
export function quoteInSource(quote: string, source: string): boolean {
  const segments = quote
    .split(/\.{3,}|…|\[\.\.\.\]/)
    .map(tokens)
    .filter((t) => t.length > 0);
  const total = segments.reduce((n, s) => n + s.length, 0);
  if (total < MIN_QUOTE_TOKENS || segments.some((s) => s.length < 2 && segments.length > 1)) return false;
  const hay = ` ${tokens(source).join(" ")} `;
  let from = 0;
  for (const seg of segments) {
    const idx = hay.indexOf(` ${seg.join(" ")} `, from);
    if (idx < 0) return false;
    from = idx + seg.join(" ").length + 1;
  }
  return true;
}

/** Character offset of the quote in the source (same tolerance as quoteInSource), or null. */
export function quoteOffset(source: string, quote: string): number | null {
  const first = quote.split(/\.{3,}|…|\[\.\.\.\]/)[0] ?? "";
  const words = first.match(/[\p{L}\p{N}]+/gu);
  if (!words?.length) return null;
  const pattern = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{L}\\p{N}]+");
  const m = new RegExp(pattern, "iu").exec(source);
  return m ? m.index : null;
}

const WORD_NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, half: 0.5, quarter: 0.25,
};

/** Numbers written with digits, normalized: "1,250.00" -> "1250", "07" -> "7". */
export function numbersIn(s: string): Set<string> {
  const out = new Set<string>();
  for (const m of s.normalize("NFKC").match(/\d[\d,]*(?:\.\d+)?/g) ?? []) {
    const n = Number(m.replace(/,/g, ""));
    if (Number.isFinite(n)) out.add(String(n));
  }
  return out;
}

function numbersInSource(s: string): Set<string> {
  const out = numbersIn(s);
  for (const w of tokens(s)) {
    const n = WORD_NUMBERS[w];
    if (n !== undefined) out.add(String(n));
  }
  return out;
}

export type RawStatement = {
  text: string;
  format?: "paragraph" | "bullet";
  citations: { source: number; quote: string }[];
};

export type RawAnswer = { answer_found: boolean; statements: RawStatement[]; missing?: string };

export type VerifiedStatement = {
  text: string;
  format: "paragraph" | "bullet";
  citations: { source: number; quote: string }[];
};

export type RemovalReason = "no_citation" | "quote_not_found" | "unsupported_number";

export type Verification = {
  statements: VerifiedStatement[];
  removed: RemovalReason[];
};

/**
 * `sources[i - 1]` is the text of source number i, as shown to the model. Numbers the user
 * typed in the question may be repeated in the answer ("at 99.2% uptime, the credit is 10%").
 */
export function verifyAnswer(raw: RawAnswer, sources: string[], question = ""): Verification {
  const fromQuestion = numbersIn(question);
  const statements: VerifiedStatement[] = [];
  const removed: RemovalReason[] = [];
  if (!raw.answer_found) return { statements, removed };

  for (const st of raw.statements) {
    const text = st.text.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, "").trim();
    if (!text) continue;
    const valid = st.citations.filter(
      (c) =>
        Number.isInteger(c.source) &&
        c.source >= 1 &&
        c.source <= sources.length &&
        quoteInSource(c.quote, sources[c.source - 1]!),
    );
    if (!st.citations.length) {
      removed.push("no_citation");
      continue;
    }
    if (!valid.length) {
      removed.push("quote_not_found");
      continue;
    }
    const allowed = new Set<string>(fromQuestion);
    for (const c of valid) for (const n of numbersInSource(sources[c.source - 1]!)) allowed.add(n);
    const unsupported = [...numbersIn(text)].filter((n) => !allowed.has(n));
    if (unsupported.length) {
      removed.push("unsupported_number");
      continue;
    }
    statements.push({ text, format: st.format === "bullet" ? "bullet" : "paragraph", citations: dedupe(valid) });
  }
  return { statements, removed };
}

function dedupe(cs: { source: number; quote: string }[]) {
  const seen = new Set<string>();
  return cs.filter((c) => {
    const key = `${c.source}:${tokens(c.quote).join(" ")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
