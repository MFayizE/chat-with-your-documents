import { describe, expect, it } from "vitest";
import { numbersIn, quoteInSource, quoteSpan, verifyAnswer } from "../src/rag/verify.js";

const policy = `## 3. Carry-over
Unused annual leave of up to 5 days may be carried over into the next calendar year. Carried-over leave must be used by 31 March, after which it lapses.`;
const table = `Leave type | Entitlement | Notes
Annual leave | 18 days | Accrues monthly from the joining date
Sick leave | 10 days | Medical certificate needed after 2 days`;

describe("quoteInSource", () => {
  it("accepts an exact quote", () => {
    expect(quoteInSource("may be carried over into the next calendar year", policy)).toBe(true);
  });

  it("ignores case, punctuation, curly quotes and line breaks", () => {
    expect(quoteInSource("Carried‑over leave must be used by 31 March", policy)).toBe(true);
    expect(quoteInSource("UNUSED ANNUAL LEAVE of up to 5 days", policy)).toBe(true);
  });

  it("matches table rows with or without the pipes", () => {
    expect(quoteInSource("Annual leave | 18 days | Accrues monthly", table)).toBe(true);
    expect(quoteInSource("Annual leave 18 days", table)).toBe(true);
  });

  it("rejects paraphrases and altered numbers", () => {
    expect(quoteInSource("employees can carry over five days", policy)).toBe(false);
    expect(quoteInSource("Unused annual leave of up to 8 days", policy)).toBe(false);
    expect(quoteInSource("Annual leave | 20 days", table)).toBe(false);
  });

  it("rejects quotes too short to prove anything", () => {
    expect(quoteInSource("5 days", policy)).toBe(false);
  });

  it("rejects a quote with a gap, which could hide a word such as 'not'", () => {
    expect(quoteInSource("Unused annual leave ... next calendar year", policy)).toBe(false);
    expect(quoteInSource("The supplier shall … refund the fee", "The supplier shall not, under any circumstances, refund the fee.")).toBe(false);
  });

  it("allows a leading or trailing ellipsis", () => {
    expect(quoteInSource("...may be carried over into the next calendar year...", policy)).toBe(true);
  });

  it("finds the exact span of the quote in the source", () => {
    const span = quoteSpan(policy, "carried-over leave must be used by 31 march");
    expect(span && policy.slice(...span)).toBe("Carried-over leave must be used by 31 March");
  });

  it("does not match across word boundaries", () => {
    expect(quoteInSource("leave of up to 5 day", policy)).toBe(false);
  });
});

describe("numbersIn", () => {
  it("normalizes formatting", () => {
    expect([...numbersIn("USD 25,000.00 and 07 days, 99.9%")]).toEqual(["25000", "7", "99.9"]);
  });
});

describe("verifyAnswer", () => {
  const sources = [policy, table];

  it("keeps statements whose quotes check out", () => {
    const v = verifyAnswer(
      {
        answer_found: true,
        statements: [
          {
            text: "You can carry over up to 5 days of annual leave [1].",
            format: "paragraph",
            citations: [{ source: 1, quote: "Unused annual leave of up to 5 days may be carried over" }],
          },
        ],
      },
      sources,
    );
    expect(v.removed).toEqual([]);
    expect(v.statements).toHaveLength(1);
    expect(v.statements[0]!.text).toBe("You can carry over up to 5 days of annual leave.");
  });

  it("drops a statement with an invented quote", () => {
    const v = verifyAnswer(
      {
        answer_found: true,
        statements: [{ text: "Leave never lapses.", citations: [{ source: 1, quote: "carried-over leave never lapses at all" }] }],
      },
      sources,
    );
    expect(v.statements).toEqual([]);
    expect(v.removed).toEqual(["quote_not_found"]);
  });

  it("drops a statement whose number is not in the cited source, even with a real quote", () => {
    const v = verifyAnswer(
      {
        answer_found: true,
        statements: [
          {
            text: "Annual leave is 20 days per year.",
            citations: [{ source: 2, quote: "Annual leave | 18 days | Accrues monthly" }],
          },
        ],
      },
      sources,
    );
    expect(v.removed).toEqual(["unsupported_number"]);
  });

  it("allows numbers the user wrote in the question", () => {
    const raw = {
      answer_found: true,
      statements: [{ text: "At 99.2% uptime the credit is 10%.", citations: [{ source: 1, quote: "falls below 99.5%, the customer receives a service credit of 10%" }] }],
    };
    const src = ["If monthly uptime falls below 99.5%, the customer receives a service credit of 10% of that month's fee."];
    expect(verifyAnswer(raw, src).removed).toEqual(["unsupported_number"]);
    expect(verifyAnswer(raw, src, "What credit do I get at 99.2% uptime?").statements).toHaveLength(1);
  });

  it("does not let a number from the question stand in for the quoted figure", () => {
    const src = ["Full-time employees receive 20 days of annual leave each calendar year."];
    const raw = (text: string) => ({
      answer_found: true,
      statements: [{ text, citations: [{ source: 1, quote: "Full-time employees receive 20 days of annual leave" }] }],
    });
    const question = "Is annual leave 18 days?";
    expect(verifyAnswer(raw("Annual leave is 18 days."), src, question).removed).toEqual(["unsupported_number"]);
    expect(verifyAnswer(raw("No, annual leave is 20 days, not 18."), src, question).statements).toHaveLength(1);
  });

  it("drops a figure taken from a neighboring table row", () => {
    const src = ["Plan | Region | Price\nTeam | Germany | 53.90\nBusiness | Germany | 108.90"];
    const v = verifyAnswer(
      {
        answer_found: true,
        statements: [{ text: "The Team plan in Germany costs 108.90.", citations: [{ source: 1, quote: "Team | Germany | 53.90" }] }],
      },
      src,
    );
    expect(v.removed).toEqual(["unsupported_number"]);
  });

  it("accepts spelled-out numbers in the source", () => {
    const v = verifyAnswer(
      {
        answer_found: true,
        statements: [{ text: "There are 3 parties.", citations: [{ source: 1, quote: "the three parties agree to the terms" }] }],
      },
      ["Recitals: the three parties agree to the terms below."],
    );
    expect(v.statements).toHaveLength(1);
  });

  it("drops uncited statements and citations to sources that do not exist", () => {
    const v = verifyAnswer(
      {
        answer_found: true,
        statements: [
          { text: "Some claim.", citations: [] },
          { text: "Other claim.", citations: [{ source: 9, quote: "Unused annual leave of up to 5 days" }] },
        ],
      },
      sources,
    );
    expect(v.statements).toEqual([]);
    expect(v.removed).toEqual(["no_citation", "quote_not_found"]);
  });

  it("returns nothing when the model says the answer is not there", () => {
    expect(verifyAnswer({ answer_found: false, statements: [] }, sources).statements).toEqual([]);
  });
});
