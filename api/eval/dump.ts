// Dev helper: print extracted blocks and chunks for a file. Usage: npx tsx eval/dump.ts <file>
import { readFileSync } from "node:fs";
import { extract, detectKind } from "../src/ingest/extract.js";
import { chunkDocument } from "../src/ingest/chunker.js";
const file = process.argv[2]!;
const data = readFileSync(file);
const ex = await extract(detectKind(file, data), data, 1000);
console.log(JSON.stringify({ pageCount: ex.pageCount, pagesWithoutText: ex.pagesWithoutText }));
for (const c of chunkDocument(ex.pages)) {
  console.log(`--- chunk ${c.ordinal} [${c.kind}] p${c.pageStart}-${c.pageEnd} section=${c.section} (${c.content.length} chars)`);
  console.log(c.content);
}
