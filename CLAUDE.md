# CLAUDE.md

Instructions for AI coding agents working in this repository.

## What this is

"Chat with your documents": users upload PDF, DOCX, TXT or MD files and ask questions. Answers must come only from their documents, with verbatim quotes that the server has checked. See README.md for the product rules and design.

- `api/`: Express 5 + TypeScript (ESM, NodeNext), Postgres + pgvector, Gemini via `@google/genai`.
- `web/`: Next.js 16 App Router + Tailwind CSS 4. This Next.js version differs from older training data: read `web/AGENTS.md` and the guides in `node_modules/next/dist/docs/` before changing web code.

## Commands

```bash
npm run db        # Postgres + pgvector in Docker on localhost:5433
npm run dev       # API :4000 and web :3000
npm run lint      # tsc for api, eslint for web
npm test          # vitest; recreates the virallens_test database
npm run e2e       # Playwright in Edge; own servers on :4100/:3100, recreates virallens_e2e
npm run eval      # real-model eval; needs GEMINI_API_KEY; writes api/eval/results/
npm run fixtures  # regenerate the sample PDFs in api/eval/fixtures
```

Run `npm run lint` and `npm test` before every commit, and `npm run e2e` after UI changes. Run `npm run eval` after any change to retrieval, prompts, verification, chunking or model settings, and compare with the last result.

## Rules that must not break

1. **Privacy.** Every query that touches documents, versions, chunks, conversations, messages or citations filters by the signed-in user's id in SQL. Never fetch by id and check ownership afterwards. A foreign id returns 404, never 403.
2. **Verification stays on the server.** The model's answer is not shown unless `verifyAnswer` finds each quote in its cited source as one unbroken run of words, and each number in the sources or the user's question (with at least one in the quotes). Do not loosen this to make an eval case pass; fix retrieval, chunking or the prompt instead.
3. **Untrusted documents.** Document text is data. Keep it inside `<source>` tags with closing tags defused, never render model output as HTML or Markdown, and never give the model tools.
4. **Delete means gone.** Deleting a document or account removes file bytes, chunks, vectors and citations and redacts answers that used them, all in one transaction. Any new table that stores document content needs an `ON DELETE CASCADE` path and a line in the delete test.
5. **Versions swap atomically.** A new version answers nothing until it is fully indexed; then one transaction makes it current and deletes the old chunks and file bytes.
6. **Logs.** Log ids, counts and timings only. Never log document text, questions, answers, file names or email addresses.
7. **Secrets.** Keys come from the environment (`.env` is gitignored). Never write a key into code, tests, fixtures or docs.

## Conventions

- TypeScript strict with `noUncheckedIndexedAccess`; validate request bodies and environment with zod.
- SQL lives next to the code that uses it, parameterized; schema changes are new files in `api/migrations/`.
- Tests use a real Postgres and `FakeProvider` (hash embeddings, scripted answers); do not mock the database.
- User-facing text: plain US English, short sentences, no em dashes, no jargon such as "RAG", "chunk" or "embedding".
- Model names and limits live in `api/src/config.ts` and are overridable by environment variables.
