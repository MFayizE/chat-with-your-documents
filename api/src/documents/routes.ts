import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import { config } from "../config.js";
import { pool, tx } from "../db/pool.js";
import { currentUser, requireUser } from "../auth/sessions.js";
import { HttpError, notFound } from "../http/errors.js";
import { MIME, detectKind } from "../ingest/extract.js";
import { UnsupportedDocumentError } from "../ingest/types.js";
import { CLEAR_CONTENT, pokeWorker } from "../ingest/worker.js";

const uuid = z.uuid();
const docId = (raw: unknown) => {
  const r = uuid.safeParse(raw);
  if (!r.success) throw notFound("Document not found.");
  return r.data;
};

type DocRow = {
  id: string;
  title: string;
  created_at: Date;
  updated_at: Date;
  version_number: number | null;
  filename: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  page_count: number | null;
  pages_without_text: number[] | null;
  summary: string | null;
  topics: string[] | null;
  suggested_questions: string[] | null;
  processed_at: Date | null;
  has_instruction_text: boolean | null;
  instruction_pages: number[] | null;
  pending_version: number | null;
  pending_status: string | null;
  pending_error: string | null;
  pending_filename: string | null;
  pending_created_at: Date | null;
  progress_stage: string | null;
  progress_done: number | null;
  progress_total: number | null;
  retry_at: Date | null;
};

const LIST_SQL = `
  SELECT d.id, d.title, d.created_at, d.updated_at,
         cv.version_number, cv.filename, cv.mime_type, cv.size_bytes, cv.page_count, cv.pages_without_text,
         cv.summary, cv.topics, cv.suggested_questions, cv.processed_at,
         cv.has_instruction_text, cv.instruction_pages,
         pv.version_number AS pending_version, pv.status AS pending_status,
         pv.error AS pending_error, pv.filename AS pending_filename, pv.created_at AS pending_created_at,
         pv.progress_stage, pv.progress_done, pv.progress_total, pv.retry_at
  FROM documents d
  LEFT JOIN document_versions cv ON cv.id = d.current_version_id
  LEFT JOIN LATERAL (
    SELECT v.version_number, v.status, v.error, v.filename, v.created_at,
           v.progress_stage, v.progress_done, v.progress_total, v.retry_at
    FROM document_versions v
    WHERE v.document_id = d.id
      AND v.id IS DISTINCT FROM d.current_version_id
      AND v.status IN ('queued', 'processing', 'failed')
    ORDER BY v.version_number DESC LIMIT 1
  ) pv ON true
  WHERE d.user_id = $1`;

function toDto(r: DocRow) {
  return {
    id: r.id,
    title: r.title,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    current:
      r.version_number === null
        ? null
        : {
            versionNumber: r.version_number,
            filename: r.filename,
            mimeType: r.mime_type,
            sizeBytes: r.size_bytes,
            pageCount: r.page_count,
            pagesWithoutText: r.pages_without_text ?? [],
            summary: r.summary,
            topics: r.topics ?? [],
            suggestedQuestions: r.suggested_questions ?? [],
            processedAt: r.processed_at,
            hasInstructionText: r.has_instruction_text ?? false,
            instructionPages: r.instruction_pages ?? [],
          },
    pending:
      r.pending_version === null
        ? null
        : {
            versionNumber: r.pending_version,
            status: r.pending_status,
            error: r.pending_error,
            filename: r.pending_filename,
            createdAt: r.pending_created_at,
            progress: {
              stage: r.progress_stage,
              done: r.progress_done,
              total: r.progress_total,
              retryAt: r.retry_at,
            },
          },
  };
}

async function getDoc(userId: string, id: string) {
  const { rows } = await pool.query<DocRow>(`${LIST_SQL} AND d.id = $2`, [userId, id]);
  if (!rows[0]) throw notFound("Document not found.");
  return toDto(rows[0]);
}

/** Busboy decodes multipart filenames as latin1; browsers send UTF-8. */
function cleanFilename(original: string): string {
  let name = original;
  const utf8 = Buffer.from(original, "latin1").toString("utf8");
  if (!utf8.includes("�")) name = utf8;
  name = name.replace(/[\\/\u0000-\u001f]/g, "_").trim();
  if (name.length > 200) {
    const ext = name.match(/\.[A-Za-z0-9]{1,10}$/)?.[0] ?? "";
    name = name.slice(0, 200 - ext.length) + ext;
  }
  return name || "document";
}

function readUpload(file: Express.Multer.File | undefined) {
  if (!file) throw new HttpError(400, "Choose a file to upload.");
  const filename = cleanFilename(file.originalname);
  let kind;
  try {
    kind = detectKind(filename, file.buffer);
  } catch (err) {
    if (err instanceof UnsupportedDocumentError) throw new HttpError(415, err.message);
    throw err;
  }
  return {
    filename,
    mime: MIME[kind],
    data: file.buffer,
    size: file.size,
    sha256: createHash("sha256").update(file.buffer).digest("hex"),
  };
}

export const TOO_LARGE = `That file is too large. The limit is ${config.MAX_FILE_MB} MB.`;

/** True when a request says its body is bigger than any allowed upload (plus multipart framing). */
export function declaredTooLarge(req: IncomingMessage): boolean {
  return Number(req.headers["content-length"] ?? 0) > config.MAX_FILE_MB * 1024 * 1024 + 64 * 1024;
}

export function documentsRouter() {
  const r = Router();
  const multipart = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.MAX_FILE_MB * 1024 * 1024, files: 1 },
  }).single("file");
  // Refuse an oversized upload from its declared length without buffering it: the rest of the body
  // is read and thrown away, so the client always gets to read the 413.
  const upload: RequestHandler = (req, res, next) => {
    if (declaredTooLarge(req)) {
      req.resume();
      next(new HttpError(413, TOO_LARGE));
      return;
    }
    multipart(req, res, next);
  };
  r.use(requireUser);

  r.get("/", async (req, res) => {
    const { rows } = await pool.query<DocRow>(`${LIST_SQL} ORDER BY d.updated_at DESC`, [currentUser(req).id]);
    res.json({ documents: rows.map(toDto) });
  });

  r.post("/", upload, async (req, res) => {
    const user = currentUser(req);
    const f = readUpload(req.file);

    // The same bytes already uploaded: point at the existing document instead of indexing twice.
    const dup = await pool.query<{ document_id: string }>(
      `SELECT v.document_id FROM document_versions v
       JOIN documents d ON d.id = v.document_id
       WHERE v.user_id = $1 AND v.sha256 = $2 AND v.status IN ('queued', 'processing', 'ready')
       LIMIT 1`,
      [user.id, f.sha256],
    );
    if (dup.rows[0]) {
      res.json({ document: await getDoc(user.id, dup.rows[0].document_id), duplicate: true });
      return;
    }

    const id = await tx(async (c) => {
      const count = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM documents WHERE user_id = $1", [user.id]);
      if ((count.rows[0]?.n ?? 0) >= config.MAX_DOCUMENTS_PER_USER) {
        throw new HttpError(429, `You can keep up to ${config.MAX_DOCUMENTS_PER_USER} documents. Delete one to upload more.`);
      }
      const d = await c.query<{ id: string }>(
        "INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id",
        [user.id, f.filename],
      );
      const documentId = d.rows[0]!.id;
      await c.query(
        `INSERT INTO document_versions (document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, file_data)
         VALUES ($1, $2, 1, $3, $4, $5, $6, $7)`,
        [documentId, user.id, f.filename, f.mime, f.size, f.sha256, f.data],
      );
      return documentId;
    });
    pokeWorker();
    res.status(202).json({ document: await getDoc(user.id, id), duplicate: false });
  });

  // Upload a newer version of an existing document. The current version keeps answering until
  // the new one is fully indexed; then the swap happens in one transaction (see worker.ts).
  r.post("/:id/versions", upload, async (req, res) => {
    const user = currentUser(req);
    const id = docId(req.params.id);
    const f = readUpload(req.file);

    await tx(async (c) => {
      const doc = await c.query<{ current_sha: string | null }>(
        `SELECT cv.sha256 AS current_sha FROM documents d
         LEFT JOIN document_versions cv ON cv.id = d.current_version_id
         WHERE d.id = $1 AND d.user_id = $2 FOR UPDATE OF d`,
        [id, user.id],
      );
      if (!doc.rows[0]) throw notFound("Document not found.");
      if (doc.rows[0].current_sha === f.sha256) {
        throw new HttpError(409, "This file is identical to the current version.");
      }
      // Older uploads still waiting in the queue are pointless now.
      await c.query(
        `UPDATE document_versions SET status = 'superseded', ${CLEAR_CONTENT} WHERE document_id = $1 AND status = 'queued'`,
        [id],
      );
      await c.query(
        `INSERT INTO document_versions (document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, file_data)
         SELECT $1, $2, COALESCE(MAX(version_number), 0) + 1, $3, $4, $5, $6, $7
         FROM document_versions WHERE document_id = $1`,
        [id, user.id, f.filename, f.mime, f.size, f.sha256, f.data],
      );
      await c.query("UPDATE documents SET updated_at = now() WHERE id = $1", [id]);
    });
    pokeWorker();
    res.status(202).json({ document: await getDoc(user.id, id) });
  });

  // Try a failed upload again (for example after the AI service was busy).
  r.post("/:id/retry", async (req, res) => {
    const user = currentUser(req);
    const id = docId(req.params.id);
    const upd = await pool.query(
      `UPDATE document_versions v
       SET status = 'queued', error = NULL, attempts = 0, retry_at = NULL, progress_stage = NULL
       FROM documents d
       WHERE d.id = $1 AND d.user_id = $2 AND v.document_id = d.id AND v.user_id = $2
         AND v.status = 'failed' AND v.file_data IS NOT NULL
         AND v.version_number = (SELECT max(version_number) FROM document_versions WHERE document_id = d.id)`,
      [id, user.id],
    );
    if (!upd.rowCount) throw new HttpError(409, "There is no failed upload to retry.");
    pokeWorker();
    res.status(202).json({ document: await getDoc(user.id, id) });
  });

  // Give up on a failed new version and keep the current one. Its file bytes are deleted.
  r.delete("/:id/pending", async (req, res) => {
    const user = currentUser(req);
    const id = docId(req.params.id);
    const del = await pool.query(
      `DELETE FROM document_versions v USING documents d
       WHERE d.id = $1 AND d.user_id = $2 AND v.document_id = d.id AND v.user_id = $2
         AND v.status = 'failed' AND d.current_version_id IS NOT NULL AND v.id <> d.current_version_id`,
      [id, user.id],
    );
    if (!del.rowCount) throw new HttpError(409, "There is no failed new version to dismiss.");
    res.json({ document: await getDoc(user.id, id) });
  });

  // The original file, for the owner only (used to open a cited PDF at the right page).
  r.get("/:id/file", async (req, res) => {
    const user = currentUser(req);
    const id = docId(req.params.id);
    const { rows } = await pool.query<{ filename: string; mime_type: string; file_data: Buffer | null }>(
      `SELECT v.filename, v.mime_type, v.file_data FROM documents d
       JOIN document_versions v ON v.id = d.current_version_id
       WHERE d.id = $1 AND d.user_id = $2`,
      [id, user.id],
    );
    const f = rows[0];
    if (!f?.file_data) throw notFound("File not found.");
    const isText = f.mime_type === "text/plain";
    res.setHeader("Content-Type", isText ? "text/plain; charset=utf-8" : f.mime_type);
    res.setHeader(
      "Content-Disposition",
      `${f.mime_type === MIME.docx ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
    );
    res.setHeader("Cache-Control", "private, no-store");
    if (isText) res.setHeader("Content-Security-Policy", "sandbox");
    res.send(f.file_data);
  });

  // Hard delete. One transaction removes the document, every version's bytes, all chunks and
  // vectors, every citation quoting it, and blanks chat answers that used it.
  r.delete("/:id", async (req, res) => {
    const user = currentUser(req);
    const id = docId(req.params.id);
    const redacted = await tx(async (c) => {
      const doc = await c.query("SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE", [id, user.id]);
      if (!doc.rows[0]) throw notFound("Document not found.");
      const upd = await c.query(
        `UPDATE messages SET content = '', answer = NULL, outcome = 'redacted'
         WHERE user_id = $2 AND role = 'assistant'
           AND id IN (SELECT message_id FROM citations WHERE document_id = $1 AND user_id = $2)`,
        [id, user.id],
      );
      await c.query("DELETE FROM documents WHERE id = $1 AND user_id = $2", [id, user.id]);
      return upd.rowCount ?? 0;
    });
    res.json({ deleted: true, redactedAnswers: redacted });
  });

  return r;
}
