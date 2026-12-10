# Groundwork: chat with your documents

Upload PDFs, Word files, text or Markdown, then ask questions in plain language. Every answer shows the exact words it came from. When the answer is not in your documents, the app says so instead of guessing.

- **Live app:** TODO_DEPLOYED_URL
- **Demo video:** TODO_VIDEO_URL

Built for the ViralLens take-home. TypeScript throughout: Next.js + Tailwind CSS frontend, Express backend, Postgres with pgvector, Gemini for embeddings and answers.

## Contents

- [Run it](#run-it)
- [How it works](#how-it-works)
- [What users asked for, and what the app does](#what-users-asked-for-and-what-the-app-does)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [What I chose not to build](#what-i-chose-not-to-build)
- [Biggest risks](#biggest-risks)
- [Tests and evaluation](#tests-and-evaluation)
- [AI setup](#ai-setup)

## Run it

You need Docker and a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey).

```bash
cp .env.example .env        # then put your key in GEMINI_API_KEY
docker compose up --build
```

Open http://localhost:3000, create an account and upload a document. Sample documents (synthetic, with tables, two versions of one policy, and a contract that contains a prompt-injection attempt) are in [`api/eval/fixtures`](api/eval/fixtures).

**Local development** (Node 22; Postgres still runs in Docker):

```bash
npm install
npm run db      # Postgres + pgvector on localhost:5433
npm run dev     # API on :4000, web on :3000 (the web app proxies /api to the API)
npm test        # API tests against a real Postgres, with a fake model
npm run eval    # end-to-end eval against the real model (needs GEMINI_API_KEY)
```

Configuration lives in [`api/src/config.ts`](api/src/config.ts): models, file size and page limits, per-user quotas.

**Deploy** (Render + Neon, both have free tiers): [`render.yaml`](render.yaml) defines two Docker services, `groundwork-api` and `groundwork-web`.

1. Create a Neon project and copy its connection string (it ends in `?sslmode=require`). The API enables pgvector and runs migrations on start.
2. In Render, create a Blueprint from this repo. Fill in `DATABASE_URL`, `GEMINI_API_KEY`, `APP_ORIGIN` (the web service's public URL) and `API_URL` (the API service's public URL).
3. `API_URL` is baked into the web build, so if a URL changes, update it and redeploy the web service.

Free instances sleep when idle, so the first request after a while takes up to a minute.

## How it works

```mermaid
flowchart LR
  subgraph Upload
    A[File] --> B[Detect type from bytes]
    B --> C[(Postgres: version row + original bytes)]
    C --> D[Queue worker]
    D --> E[Layout-aware extraction<br/>lines, cells, tables, headings]
    E --> F[Chunking<br/>sections, whole table rows,<br/>repeated headers, page map]
    F --> G[Embeddings + summary]
    G --> H[Atomic swap:<br/>new chunks in, old version out]
  end
  subgraph Ask
    Q[Question] --> R[Rewrite follow-ups as standalone]
    R --> S[Hybrid search<br/>pgvector + full text, RRF<br/>this user, current versions only]
    S --> T[Model answers as JSON:<br/>statements + verbatim quotes]
    T --> V[Verify every quote and number<br/>against the sources]
    V -->|verified| W[Answer with citations]
    V -->|nothing verified| X[Not found + closest passages]
  end
```

**Ingestion.** An upload is stored as a new `document_versions` row (original bytes in Postgres) and indexed by a worker that claims jobs with `FOR UPDATE SKIP LOCKED`, so it survives restarts. PDF text comes from pdf.js as positioned text runs; [`extract-pdf.ts`](api/src/ingest/extract-pdf.ts) rebuilds lines from baselines, splits cells at wide gaps, and turns runs of multi-cell lines into tables, so `Enterprise | Germany | 273.90 | 25` stays one row instead of becoming loose words. [`chunker.ts`](api/src/ingest/chunker.ts) follows headings, never splits a table row, repeats the header row when a table continues into another chunk or onto the next page, and records where each page starts so citations can point at the exact page. Each chunk is embedded with its document title and section as context. A short summary, topics and suggested questions are generated per document.

**Answering.** [`retrieve.ts`](api/src/rag/retrieve.ts) runs vector search (cosine, pgvector) and keyword search (Postgres full text) over the user's own chunks and fuses them with reciprocal rank fusion. Keyword search catches exact tokens embeddings blur, such as clause numbers, invoice IDs and amounts. The model gets up to 8 numbered sources and must return JSON: statements, each with a source number and a verbatim quote. [`verify.ts`](api/src/rag/verify.ts) then checks, in code, that every quote really occurs in the cited source and that every number in a statement occurs in its sources or in the question. Statements that fail are dropped and the user is told how many. If nothing survives, the reply is "Not found in your documents" with the closest passages, clearly labeled as not an answer.

**Reading an answer.** Each statement carries citation markers. The sources list shows document, version, page and the quote; opening one shows the surrounding passage with the quote highlighted and a link to the original file at that page.

## What users asked for, and what the app does

| What users said | What the app does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | Every statement must carry a verbatim quote that the server finds in the cited passage; numbers are checked too. Unverifiable statements are removed, and with nothing verified the app says "not found" rather than guessing. Citations show document, version, exact page and the highlighted passage. |
| "My documents are private." | Every query filters by the signed-in user inside SQL, including retrieval. Files are served only to their owner. Logs hold ids and timings, never document text, questions or answers. Tests prove a second user cannot list, read, download, delete, version, cite or retrieve another user's documents, even by passing their ids. |
| "I often upload a newer version." | "Upload new version" on each document, and a prompt when you upload a file with the same name. The old version keeps answering until the new one is fully indexed; then one transaction inserts the new chunks and deletes the old ones, so there is never a moment where both or neither answer. Older answers are labeled "older version". |
| "My files are long PDFs full of tables." | Layout-aware extraction keeps table rows and columns, chunks repeat table headers, hybrid search matches exact figures, citations point at the exact page. Up to 600 pages and 25 MB per file. Pages with no text layer are listed as unreadable instead of silently skipped. |
| "Half my documents were written by other people." | Each document gets an AI summary, topics and suggested questions so you know what is in it. Document text is treated as untrusted: prompts mark it as data, answers render as plain text (no HTML, links or images that could leak data), and a planted "ignore previous instructions" in a contract does not change the answer (it is one of the eval cases). |
| "When I delete something, I expect it to be gone." | Deleting a document removes, in one transaction, the file bytes of every version, all chunks and vectors, every quote taken from it, and blanks every chat answer that used it. There is no second vector store to fall out of sync. Account deletion removes everything. |

## Decisions and trade-offs

**1. Verify before showing, instead of streaming tokens.** The answer is generated in full, checked, and only then shown. Users wait about 2 to 3 seconds without streamed text, but they never see a sentence that later turns out to be unsupported. This is the decision I would defend hardest: for people who act on these answers, a citation that is checked by code is worth more than one that is merely requested in a prompt.

**2. One Postgres for everything.** Users, files, chunks, vectors and chats live in one database. Deleting or replacing a document is a single transaction, and privacy is enforced in one place. A separate vector database would add a second copy of the data that can lag behind a delete. Search is an exact scan over one user's chunks (b-tree on `user_id`) rather than a global ANN index: per-user collections are small, exact search has perfect recall, and ANN indexes with a per-user filter lose recall. The scale path is HNSW with pgvector iterative scans, or partitioning by user.

**3. Hybrid retrieval.** Vector search alone misses exact strings like `14.2`, `INV-0042` or `18%`; keyword search alone misses paraphrases. Reciprocal rank fusion combines them without tuning score scales.

**4. Parse PDFs in code.** pdf.js plus a layout pass is free, fast and keeps documents away from yet another service. The cost: scanned PDFs are not supported (they are detected and reported), and unusual layouts can still come out imperfect.

**5. Versions as rows with an atomic swap.** Old chunks and old file bytes are deleted when a new version goes live; only version metadata stays, so old answers can say which version they came from.

**6. Model choice by measurement.** The answer model is `gemini-3.6-flash` with thinking set to low, with `gemini-3.5-flash-lite` as an automatic fallback when the first is overloaded or over quota. The fallback's output goes through the same verification. In testing, `gemini-3.8-flash` took about 16 seconds for one answer and returned 503 "high demand", while the eval passed 18 of 18 cases with the chosen setup at a 2.7 second median. Embeddings use `gemini-embedding-001` at 1536 dimensions. All of these are environment variables.

**7. Sessions, not JWTs.** A random token in an httpOnly, SameSite=Lax cookie, stored only as a SHA-256 hash. The browser talks only to the Next.js origin, which proxies `/api` to Express, so there is no CORS and no token in JavaScript. State-changing requests from another origin are rejected.

**8. Postgres as the job queue and file store.** `SKIP LOCKED` gives a restart-safe queue without Redis; files up to 25 MB in `bytea` keep delete transactional. Both would move (to a real queue and object storage with lifecycle rules) at higher volume.

## What I chose not to build

- **OCR for scanned PDFs.** Pages without text are flagged so users know. Next step: send only those pages to a vision model.
- **Token streaming.** It conflicts with verify-before-show (decision 1). Stage indicators are a cheaper middle ground.
- **Password reset, email verification, SSO.** They need email infrastructure. Password reset is the most important missing piece for real users.
- **Sharing and teams.** The privacy model is single-owner on purpose; sharing needs a permission model designed up front, not bolted on.
- **Spreadsheets, slides and images.** Different extraction problems; PDF, DOCX, text and Markdown cover the documents described in the brief.
- **An LLM judge for every answer.** It would catch misreadings that a real quote can hide (see risk 1), but doubles cost and latency. Better as a targeted check for high-stakes questions.

## Biggest risks

1. **A real quote can still back a wrong statement.** The model could quote the right row and misread a column, or miss a negation. The number check catches wrong figures, and quotes sit right under the answer, but entailment is not proven. Next: an entailment check on answers with numbers or dates, and an eval set built from real customer documents.
2. **Document text goes to the model provider.** Chunks are sent to Google for embeddings and answers. On the free tier Google may use that content to improve its products, so production must run on a paid tier (or Vertex AI with data residency) with a data processing agreement.
3. **Extraction quality on messy PDFs.** Multi-column layouts, rotated tables, merged cells and scans can produce garbled text, which shows up as "not found" or the wrong row. Pages without text are reported; others fail quietly. Next: an extraction preview per document and a table-structure model.
4. **Prompt injection.** Documents are data, the model has no tools, answers render as plain text and every quote is verified, so an injected document cannot exfiltrate data or put false claims in front of the user. It can still try to make the model refuse or omit things.
5. **Cost and abuse.** Anyone can sign up, and every upload and question costs money. There are per-user limits (documents, questions per minute and per day, file size, pages) and rate-limited auth, but no email verification or spend alerts yet.
6. **"Gone" means gone from the app, immediately.** Postgres still holds deleted rows until vacuum, and backups and the provider's logs keep data for their retention periods. A real launch needs a written retention policy that says so.

## Tests and evaluation

**Tests** (`npm test`, 35 tests): quote and number verification; PDF table extraction and page mapping; chunking (header repetition across chunks and pages, sentence splitting); and HTTP-level tests against a real Postgres with a deterministic fake model that cover sign-up and login, CSRF origin check, upload and indexing, verified answers, not-found, duplicate uploads, privacy between two users (including retrieval by foreign document id), version swap (old version keeps answering until the new one is ready, then never again), delete with redaction, and account deletion.

**Eval** (`npm run eval`): 18 questions over the fixtures through the real API and model, covering table lookups, a table that crosses a page break, multi-document and partly answerable questions, three questions the documents cannot answer, a prompt-injection attempt, and three questions after a new version replaces the old one. Last run: 18/18 passed, median latency 2.7 s, max 4.0 s (`gemini-3.6-flash`, thinking low). That run used a free-tier key, and quota limits sent 10 of the 18 answers to the `gemini-3.5-flash-lite` fallback, so both models passed through the same verification. Results are written to `api/eval/results/` (gitignored).

## Project layout

```
api/                 Express API (TypeScript)
  migrations/        SQL schema
  src/auth/          sign-up, login, sessions
  src/documents/     upload, versions, file download, delete
  src/ingest/        extraction, chunking, summaries, queue worker
  src/rag/           retrieval, answer generation, verification
  src/chat/          conversations, asking, citations
  test/              vitest suites
  eval/              fixtures, eval cases and runner
web/                 Next.js app (App Router, Tailwind CSS)
docker-compose.yml   Postgres + API + web
```

## AI setup

See [docs/AI_SETUP.md](docs/AI_SETUP.md): the tools and instructions used ([CLAUDE.md](CLAUDE.md)), the main prompts, and where the AI was wrong and how it was caught.
