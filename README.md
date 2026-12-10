# Groundwork: chat with your documents

[![CI](https://github.com/MFayizE/chat-with-your-documents/actions/workflows/ci.yml/badge.svg)](https://github.com/MFayizE/chat-with-your-documents/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Next.js 16](https://img.shields.io/badge/Next.js_16-000000?logo=nextdotjs&logoColor=white)
![Express 5](https://img.shields.io/badge/Express_5-000000?logo=express&logoColor=white)
![Postgres with pgvector](https://img.shields.io/badge/Postgres_%2B_pgvector-4169E1?logo=postgresql&logoColor=white)
![Gemini](https://img.shields.io/badge/Gemini-8E75B2?logo=googlegemini&logoColor=white)

Upload PDFs, Word files, text or Markdown, then ask questions in plain language. Every answer shows the exact words it came from. When the answer is not in your documents, the app says so instead of guessing.

**[Live app](https://web-production-df9b7155.up.railway.app)** · **[Demo video (4 min)](https://www.youtube.com/watch?v=lft4Gc3mNkQ)**

![An answer with its source open: the quoted row is highlighted in the pricing table on page 2](docs/screenshots/answer-with-source.png)

TypeScript throughout: Next.js + Tailwind CSS frontend, Express backend, Postgres with pgvector, Gemini for embeddings and answers.

## Highlights

- **Answers you can check.** Every statement carries a word-for-word quote that the server finds in the source before anything is shown, and every number is checked too. If nothing can be verified, the app says "Not found in your documents", never a guess.
- **Made for real PDFs.** Layout-aware extraction keeps table rows and columns, even when a table runs onto the next page. A citation opens the exact row on the exact page.
- **Private by construction.** Every database query, vector search included, is filtered by the signed-in user. Tests try to reach another account's documents and fail.
- **Versions and deletes that hold.** A new version takes over in one step once it is fully indexed. Deleting a document removes the file, its search index and every answer that quoted it.
- **Documents are data, not instructions.** Text aimed at AI assistants is flagged on the document, treated as plain text and never followed.
- **Tested.** 55 API tests against a real Postgres, 9 browser tests, and an 18-question evaluation against the real model (18/18).

## Screenshots

| | |
|---|---|
| ![Document card with AI summary, topics, suggested questions and a warning about text addressed to AI assistants](docs/screenshots/documents.png) | ![A prompt-injection attempt has no effect, and a question the documents cannot answer gets "Not found"](docs/screenshots/not-found.png) |
| **Know what is in a document.** Summary, topics and suggested questions, plus a warning when a file contains text aimed at AI assistants. | **No guessing.** The planted instruction is ignored, and a question the documents cannot answer gets "Not found" with the closest passages. |
| ![After a new version is uploaded, the earlier answer is labeled "older version" and the new answer cites version 2](docs/screenshots/versions.png) | ![Dark mode, with the source panel showing the quoted table row highlighted](docs/screenshots/dark-mode.png) |
| **New versions.** The old answer is labeled "older version"; the new one cites version 2. | **Dark mode** follows the system setting. |

<p align="center">
  <img src="docs/screenshots/phone-chat.png" width="260" alt="Chat on a phone">
  &nbsp;&nbsp;
  <img src="docs/screenshots/phone-source.png" width="260" alt="Source view on a phone, with the quoted table row highlighted">
  <br>
  <sub>On a phone, documents and conversations move into a drawer and sources open full screen.</sub>
</p>

## Contents

- [Run it](#run-it)
- [How it works](#how-it-works)
- [What users asked for, and what the app does](#what-users-asked-for-and-what-the-app-does)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [What I chose not to build](#what-i-chose-not-to-build)
- [Biggest risks](#biggest-risks)
- [Tests and evaluation](#tests-and-evaluation)
- [AI setup](#ai-setup)
- [License](#license)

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
npm run e2e     # browser tests (Playwright, installed Edge), with the offline model
npm run eval    # end-to-end eval against the real model (needs GEMINI_API_KEY)
```

Configuration lives in [`api/src/config.ts`](api/src/config.ts): models, file size and page limits, per-user quotas.

**Deploy on Railway.** Three services in one project. Nothing sleeps, so there is no cold start.

1. Add the **pgvector** Postgres template (Railway's plain Postgres image does not include the extension). The API enables `vector` and runs migrations on start.
2. Add a service from this GitHub repo, name it `api`, and set these variables:
   - `RAILWAY_DOCKERFILE_PATH=api/Dockerfile`
   - `PORT=4000`
   - `DATABASE_URL=${{pgvector.DATABASE_URL}}` (use your database service's name)
   - `GEMINI_API_KEY`
   - `APP_ORIGIN`: the web service's public URL from step 3

   Set the health check path to `/api/health`. Do not give it a public domain: only the web service talks to the API.
3. Add a second service from the same repo, name it `web`, and set `RAILWAY_DOCKERFILE_PATH=web/Dockerfile`, `PORT=3000` and `API_URL=http://api.railway.internal:4000`. Generate a public domain on port 3000, then set `APP_ORIGIN` on `api` to that URL.

Notes:

- Both services build from the repository root, because the Dockerfiles share the npm workspace lockfile.
- `API_URL` is fixed when the web image is built, so redeploy the web service after changing it. The web server reaches the API over Railway's private network.
- `APP_ORIGIN` must match the web URL exactly (`https://`, no trailing slash), or sign-in and uploads are rejected as cross-site requests.
- Keep the database on Railway rather than a scale-to-zero service such as Neon. The API checks its job queue every 1.5 seconds, which would keep such a database awake all the time.

**Alternative: Render + Neon**, both with free tiers. [`render.yaml`](render.yaml) defines the two services. Use Neon's connection string (it ends in `?sslmode=require`) as `DATABASE_URL`, and the API service's public URL as `API_URL`. Free Render instances sleep when idle, so the first request after a while takes up to a minute.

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

**Ingestion.** An upload is stored as a new `document_versions` row (original bytes in Postgres) and indexed by a worker that claims jobs with `FOR UPDATE SKIP LOCKED`, so it survives restarts. PDF text comes from pdf.js as positioned text runs; [`extract-pdf.ts`](api/src/ingest/extract-pdf.ts) rebuilds lines from baselines, splits cells at wide gaps, and turns runs of multi-cell lines into tables, so `Enterprise | Germany | 273.90 | 25` stays one row instead of becoming loose words. [`chunker.ts`](api/src/ingest/chunker.ts) follows headings, never splits a table row, repeats the header row when a table continues into another chunk or onto the next page, and records where each page starts so citations can point at the exact page. Each chunk is embedded with its document title and section as context. A short summary, topics and suggested questions are generated per document, and text addressed to AI assistants ("ignore all previous instructions ...") is flagged with its page. The user sees progress while a long file is indexed. If the AI service is busy, indexing is retried later with growing delays, then marked failed with Retry and Dismiss buttons. If the document is deleted mid-way, indexing stops and sends no more of its text to the AI service.

**Answering.** [`retrieve.ts`](api/src/rag/retrieve.ts) runs vector search (cosine, pgvector) and keyword search (Postgres full text) over the user's own chunks and fuses them with reciprocal rank fusion. Keyword search catches exact tokens embeddings blur, such as clause numbers, invoice IDs and amounts. The model gets up to 8 numbered sources and must return JSON: statements, each with a source number and a verbatim quote. [`verify.ts`](api/src/rag/verify.ts) then checks, in code:

- every quote occurs in the cited source as one unbroken run of words (a "..." in the middle could hide a "not");
- every number in a statement occurs in its sources or in the user's own question;
- a statement with numbers shares at least one with its quotes, so a figure cannot come from the neighboring table row.

Statements that fail are dropped and the user is told how many. The quote shown is cut from the document itself, not the model's copy of it. The model's note on what the documents do not cover is shown only if it just names parts of the question, since it is unverified text. If nothing survives, the reply is "Not found in your documents" with the closest passages, clearly labeled as not an answer.

**Reading an answer.** Each statement carries citation markers. The sources list shows document, version, page and the quote; opening one shows the surrounding passage with the quote highlighted and a link to the original file at that page.

## What users asked for, and what the app does

| What users said | What the app does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | Every statement must carry a verbatim quote that the server finds in the cited passage; numbers are checked too. Unverifiable statements are removed, and with nothing verified the app says "not found" rather than guessing. Citations show document, version, exact page and the highlighted passage. |
| "My documents are private." | Every query filters by the signed-in user inside SQL, including retrieval. Files are served only to their owner. Logs hold ids and timings, never document text, questions or answers. Tests prove a second user cannot list, read, download, delete, version, cite or retrieve another user's documents, even by passing their ids. |
| "I often upload a newer version." | "Upload new version" on each document, and a prompt when you upload a file with the same name. The old version keeps answering until the new one is fully indexed; then one transaction inserts the new chunks and deletes the old ones, so there is never a moment where both or neither answer. The question box says when a new version is still indexing. Older answers are labeled "older version", and an answer being written while the swap happens is saved with that label. A failed new version can be retried or dismissed. |
| "My files are long PDFs full of tables." | Layout-aware extraction keeps table rows and columns, chunks repeat table headers (also past a running page header), hybrid search matches exact figures, and citations point at the exact page. The source view shows the passage as a real table with the quoted row marked. Up to 600 pages and 25 MB per file, with indexing progress shown. Pages with no text layer are listed as unreadable instead of silently skipped. |
| "Half my documents were written by other people." | Each document gets an AI summary, topics and suggested questions so you know what is in it, and a warning if it contains text addressed to AI assistants. Document text is treated as untrusted: prompts mark it as data, answers render as plain text (no HTML, links or images that could leak data), and a planted "ignore previous instructions" in a contract does not change the answer (it is one of the eval cases). |
| "When I delete something, I expect it to be gone." | Deleting a document removes, in one transaction, the file bytes of every version, all chunks and vectors, every quote taken from it, and blanks every chat answer that used it. There is no second vector store to fall out of sync. If the document is deleted while it is being indexed, indexing stops. If it is deleted while an answer quoting it is being written, that answer is stored as removed. Replaced versions keep no file bytes and nothing derived from their text. Account deletion removes everything. |

## Decisions and trade-offs

**1. Verify before showing, instead of streaming tokens.** The answer is generated in full, checked, and only then shown. Users wait about 2 to 3 seconds without streamed text, but they never see a sentence that later turns out to be unsupported. This is the decision I would defend hardest: for people who act on these answers, a citation that is checked by code is worth more than one that is merely requested in a prompt.

**2. One Postgres for everything.** Users, files, chunks, vectors and chats live in one database. Deleting or replacing a document is a single transaction, and privacy is enforced in one place. A separate vector database would add a second copy of the data that can lag behind a delete. Search is an exact scan over one user's chunks (b-tree on `user_id`) rather than a global ANN index: per-user collections are small, exact search has perfect recall, and ANN indexes with a per-user filter lose recall. The scale path is HNSW with pgvector iterative scans, or partitioning by user.

**3. Hybrid retrieval.** Vector search alone misses exact strings like `14.2`, `INV-0042` or `18%`; keyword search alone misses paraphrases. Reciprocal rank fusion combines them without tuning score scales. It also gives a fallback: if Gemini's embedding model is down while the answer model works, questions are searched by keyword only. That search may only produce verified answers. If it finds nothing, the user is told the AI service is busy, not that the answer is missing from their documents, because the search may have missed a paraphrase.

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
- **A second AI provider, or users' own API keys.** A second provider (say OpenAI or Anthropic) as a server-side fallback would keep answers going through a full Gemini outage, but it needs a second account and its own eval run, and switching embedding providers means re-indexing every document. Letting users paste their own keys would mean storing other people's secrets. Today a Gemini outage degrades to a clear "busy, try again" message, uploads retry on their own, and answers fall back to a smaller Gemini model.
- **An LLM judge for every answer.** It would catch misreadings that a real quote can hide (see risk 1), but doubles cost and latency. Better as a targeted check for high-stakes questions.

## Biggest risks

1. **A real quote can still back a wrong statement.** The model could quote the right row and misread a column, or miss a negation. The number check catches wrong figures, and quotes sit right under the answer, but entailment is not proven. Next: an entailment check on answers with numbers or dates, and an eval set built from real customer documents.
2. **Document text goes to the model provider.** Chunks are sent to Google for embeddings and answers. On the free tier Google may use that content to improve its products, so production must run on a paid tier (or Vertex AI with data residency) with a data processing agreement.
3. **Extraction quality on messy PDFs.** Multi-column layouts, rotated tables, merged cells and scans can produce garbled text, which shows up as "not found" or the wrong row. Pages without text are reported; others fail quietly. Next: an extraction preview per document and a table-structure model.
4. **Prompt injection.** Documents are data, the model has no tools, answers render as plain text and every quote is verified, so an injected document cannot exfiltrate data or put false claims in front of the user. It can still try to make the model refuse or omit things.
5. **Cost and abuse.** Anyone can sign up, and every upload and question costs money. There are per-user limits (documents, questions per minute and per day, file size, pages) and rate-limited auth, but no email verification or spend alerts yet.
6. **"Gone" means gone from the app, immediately.** Postgres still holds deleted rows until vacuum, and backups and the provider's logs keep data for their retention periods. A real launch needs a written retention policy that says so.
7. **Smaller known gaps**, found in a review pass and not fixed yet:
   - The number check reads digits only: "eighteen" or a minus sign in a statement is not compared with the source.
   - Hidden text in a PDF (white or tiny) is indexed and can be quoted. A scanned page that has a small digital header is not flagged as unreadable.
   - Table cells that wrap onto two lines, and key/value layouts, can come out as separate rows.
   - The AI summary is not verified like answers are. It is labeled "AI summary" and never used as a source.
   - Sign-up says when an email is already registered, which tells a visitor that the account exists.
   - One indexing queue is shared by all users, so a very long upload delays everyone else's.
   - DOCX files are unzipped without a decompressed-size limit.
   - The API sits behind the Next.js server, which passes the browser's `X-Forwarded-For` through unchanged, so the API cannot trust it for the client IP (`TRUST_PROXY=0`). The per-IP sign-up cap is therefore shared by everyone. Password guessing is limited per email, which means someone who knows an email can lock that account out for 15 minutes.

## Tests and evaluation

**Tests** (`npm test`, 55 tests) run against a real Postgres with a deterministic fake model:

- quote and number verification, including quotes with a gap, figures from a neighboring table row, and numbers that appear only in the question;
- PDF table extraction and page mapping; chunking (header repetition across chunks, pages and running headers, and data rows not mistaken for headers); strict UTF-8 decoding;
- the HTTP API: sign-up and login, CSRF origin check, upload and indexing, verified answers, not-found, duplicate uploads, privacy between two users (including retrieval by a foreign document id), version swap, delete with redaction, and account deletion;
- timing and failure: a document deleted while it is being indexed or while an answer quoting it is being written, a busy AI service (retry with backoff, then Retry and Dismiss; keyword-only search when the embedding model is down), oversized uploads, AI-directed text flagged by page, and a daily question limit that deleting conversations does not reset.

**Browser tests** (`npm run e2e`, Playwright): one test per user quote above, plus upload edge cases and a phone layout, through the real web app and API with the offline stand-in model and a separate `virallens_e2e` database. They check, among other things, that the highlighted quote and the "open at page" link point at the right page, that a second account cannot reach the first one's file by id, that the next account to sign in on the same browser tab sees nothing of the last one, that an old answer is labeled "older version" after a swap, that HTML in a document renders as text, and that a deleted account can no longer sign in. They need Postgres from `npm run db` and start their own servers on ports 4100 and 3100. They use the installed Edge; set `E2E_CHANNEL=chrome` for Chrome.

**Eval** (`npm run eval`): 18 questions over the fixtures through the real API and model, covering table lookups, a table that crosses a page break, multi-document and partly answerable questions, three questions the documents cannot answer, a prompt-injection attempt, and three questions after a new version replaces the old one. Last run, after the stricter quote and number checks: 18/18 passed and no statement was dropped, median latency 2.8 s, max 4.8 s (`gemini-3.6-flash`, thinking low, free-tier key; quota limits can send some answers to the `gemini-3.5-flash-lite` fallback, which goes through the same verification). Results are written to `api/eval/results/` (gitignored).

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
e2e/                 Playwright browser tests, one per user requirement
docs/                AI setup notes and the screenshots above
.github/workflows/   CI: type-check, lint, API tests against Postgres + pgvector, build
docker-compose.yml   Postgres + API + web
render.yaml          alternative deploy on Render (API + web), database on Neon
```

## AI setup

See [docs/AI_SETUP.md](docs/AI_SETUP.md): the tools and instructions used ([CLAUDE.md](CLAUDE.md)), the main prompts, and where the AI was wrong and how it was caught.

## License

[MIT](LICENSE) © 2026 Mohamed Fayis Elayodath
