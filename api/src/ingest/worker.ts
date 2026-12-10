import { config } from "../config.js";
import { pool, tx } from "../db/pool.js";
import { provider } from "../llm/provider.js";
import { log } from "../log.js";
import { chunkDocument } from "./chunker.js";
import { extract, type FileKind } from "./extract.js";
import { summarize } from "./summarize.js";
import { UnsupportedDocumentError, type ChunkDraft } from "./types.js";

/**
 * Background indexing. Uploads are queued as document_versions rows (status 'queued'); this loop
 * claims one at a time with FOR UPDATE SKIP LOCKED, so it survives restarts and could run as
 * several workers later without double-processing.
 */

const POLL_MS = 1500;
let wake: (() => void) | null = null;
let running = false;

export function pokeWorker() {
  wake?.();
}

export async function startWorker() {
  if (running) return;
  running = true;
  // A crash mid-processing leaves rows in 'processing'; put them back in the queue.
  await pool.query(
    "UPDATE document_versions SET status = 'queued' WHERE status = 'processing' AND attempts < 3",
  );
  await pool.query(
    "UPDATE document_versions SET status = 'failed', error = 'Processing kept failing. Please upload the file again.' WHERE status = 'processing'",
  );
  void (async () => {
    while (running) {
      let didWork = false;
      try {
        didWork = await processNext();
      } catch (err) {
        log.error("worker loop error", { error: (err as Error).message });
      }
      if (!didWork) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, POLL_MS);
          wake = () => {
            clearTimeout(t);
            resolve();
          };
        });
        wake = null;
      }
    }
  })();
}

export function stopWorker() {
  running = false;
  wake?.();
}

/** Claims and processes one queued version. Returns false when the queue is empty. */
export async function processNext(): Promise<boolean> {
  const id = await tx(async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `SELECT id FROM document_versions WHERE status = 'queued'
       ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    const row = rows[0];
    if (!row) return null;
    await c.query(
      "UPDATE document_versions SET status = 'processing', started_at = now(), attempts = attempts + 1 WHERE id = $1",
      [row.id],
    );
    return row.id;
  });
  if (!id) return false;

  const started = Date.now();
  try {
    const n = await ingestVersion(id);
    log.info("indexed version", { versionId: id, chunks: n, ms: Date.now() - started });
  } catch (err) {
    const userMessage =
      err instanceof UnsupportedDocumentError
        ? err.message
        : "We could not process this file. Please try again, or upload it in another format.";
    log.error("indexing failed", { versionId: id, error: (err as Error).message });
    await pool.query("UPDATE document_versions SET status = 'failed', error = $2 WHERE id = $1", [
      id,
      userMessage,
    ]);
  }
  return true;
}

type VersionRow = {
  id: string;
  document_id: string;
  user_id: string;
  version_number: number;
  filename: string;
  mime_type: string;
  file_data: Buffer;
};

const KIND_BY_MIME: Record<string, FileKind> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "text",
};

export async function ingestVersion(versionId: string): Promise<number> {
  const { rows } = await pool.query<VersionRow>(
    `SELECT id, document_id, user_id, version_number, filename, mime_type, file_data
     FROM document_versions WHERE id = $1`,
    [versionId],
  );
  const v = rows[0];
  if (!v || !v.file_data) return 0; // deleted or superseded while queued
  const kind = KIND_BY_MIME[v.mime_type];
  if (!kind) throw new UnsupportedDocumentError("Unsupported file type.");

  const extracted = await extract(kind, v.file_data, config.MAX_PAGES);
  const drafts = chunkDocument(extracted.pages);
  if (!drafts.length) throw new UnsupportedDocumentError("This document has no readable text.");

  // The embedded text carries the document title and section as context; the stored content
  // stays exactly as extracted, because citations are verified against it.
  const embeddings = await provider().embedDocuments(drafts.map((d) => embeddingText(v.filename, d)));
  const summary = await summarize(v.filename, drafts);

  await tx(async (c) => {
    // Lock the document. If it was deleted meanwhile, there is nothing to do.
    const doc = await c.query<{ current_version: number | null }>(
      `SELECT cv.version_number AS current_version
       FROM documents d LEFT JOIN document_versions cv ON cv.id = d.current_version_id
       WHERE d.id = $1 FOR UPDATE OF d`,
      [v.document_id],
    );
    if (!doc.rows[0]) return;
    const current = doc.rows[0].current_version;
    if (current !== null && current > v.version_number) {
      // A newer version finished first. This one is already out of date.
      await c.query("UPDATE document_versions SET status = 'superseded', file_data = NULL WHERE id = $1", [v.id]);
      return;
    }

    await insertChunks(c, v, drafts, embeddings);

    // The swap: in this same transaction, every older version stops being searchable.
    await c.query("DELETE FROM chunks WHERE document_id = $1 AND version_id <> $2", [v.document_id, v.id]);
    await c.query(
      `UPDATE document_versions SET status = 'superseded', file_data = NULL
       WHERE document_id = $1 AND id <> $2 AND status IN ('ready', 'queued', 'processing', 'failed')
         AND version_number < $3`,
      [v.document_id, v.id, v.version_number],
    );
    await c.query(
      `UPDATE document_versions SET status = 'ready', error = NULL, processed_at = now(),
         page_count = $2, pages_without_text = $3, summary = $4, topics = $5, suggested_questions = $6
       WHERE id = $1`,
      [
        v.id,
        extracted.pageCount,
        extracted.pagesWithoutText,
        summary?.summary ?? null,
        summary?.topics ?? [],
        summary?.questions ?? [],
      ],
    );
    await c.query(
      "UPDATE documents SET current_version_id = $2, title = $3, updated_at = now() WHERE id = $1",
      [v.document_id, v.id, v.filename],
    );
  });
  return drafts.length;
}

export function embeddingText(title: string, d: ChunkDraft): string {
  const where = [title, d.section].filter(Boolean).join(" > ");
  return `${where}\n\n${d.content}`;
}

async function insertChunks(
  c: import("pg").PoolClient,
  v: VersionRow,
  drafts: ChunkDraft[],
  embeddings: number[][],
) {
  const BATCH = 200;
  for (let i = 0; i < drafts.length; i += BATCH) {
    const slice = drafts.slice(i, i + BATCH);
    await c.query(
      `INSERT INTO chunks (user_id, document_id, version_id, ordinal, page_start, page_end, page_map, section, kind, content, embedding)
       SELECT $1, $2, $3, t.ordinal, t.page_start, t.page_end, t.page_map::jsonb, t.section, t.kind, t.content, t.embedding::vector
       FROM unnest($4::int[], $5::int[], $6::int[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[])
         AS t(ordinal, page_start, page_end, page_map, section, kind, content, embedding)`,
      [
        v.user_id,
        v.document_id,
        v.id,
        slice.map((d) => d.ordinal),
        slice.map((d) => d.pageStart),
        slice.map((d) => d.pageEnd),
        slice.map((d) => JSON.stringify(d.pageMap)),
        slice.map((d) => d.section),
        slice.map((d) => d.kind),
        slice.map((d) => d.content),
        slice.map((_, j) => `[${embeddings[i + j]!.join(",")}]`),
      ],
    );
  }
}
