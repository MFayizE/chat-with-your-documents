import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config } from "../config.js";
import { pool, tx } from "../db/pool.js";
import { currentUser, requireUser } from "../auth/sessions.js";
import { HttpError, notFound } from "../http/errors.js";
import { log } from "../log.js";
import { ProviderUnavailableError } from "../llm/provider.js";
import { answerQuestion, type AnswerResult, type HistoryTurn } from "../rag/answer.js";

const askBody = z.object({
  conversationId: z.uuid().optional(),
  question: z.string().trim().min(1, "Type a question.").max(2000, "That question is too long."),
  documentIds: z.array(z.uuid()).max(50).optional(),
});

const NOT_FOUND_TEXT = "I could not find this in your documents.";

type MessageRow = {
  id: string;
  role: "user" | "assistant";
  content: string;
  outcome: string | null;
  answer: unknown;
  created_at: Date;
};

type CitationRow = {
  id: string;
  message_id: string;
  kind: "cite" | "closest";
  marker: number;
  quote: string;
  document_id: string;
  document_title: string;
  version_number: number;
  page_start: number | null;
  page_end: number | null;
  is_current: boolean;
};

async function loadMessages(userId: string, conversationId: string, onlyIds?: string[]) {
  const msgs = await pool.query<MessageRow>(
    `SELECT id, role, content, outcome, answer, created_at FROM messages
     WHERE conversation_id = $1 AND user_id = $2 AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))
     ORDER BY created_at, role DESC`,
    [conversationId, userId, onlyIds ?? null],
  );
  const ids = msgs.rows.map((m) => m.id);
  const cites = ids.length
    ? await pool.query<CitationRow>(
        `SELECT c.id, c.message_id, c.kind, c.marker, c.quote, c.document_id, c.document_title,
                c.version_number, c.page_start, c.page_end,
                (c.version_id IS NOT NULL AND c.version_id = d.current_version_id) AS is_current
         FROM citations c JOIN documents d ON d.id = c.document_id
         WHERE c.message_id = ANY($1::uuid[]) AND c.user_id = $2
         ORDER BY c.marker`,
        [ids, userId],
      )
    : { rows: [] as CitationRow[] };
  return msgs.rows.map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    outcome: m.outcome,
    answer: m.answer,
    createdAt: m.created_at,
    citations: cites.rows
      .filter((c) => c.message_id === m.id)
      .map((c) => ({
        id: c.id,
        kind: c.kind,
        marker: c.marker,
        quote: c.quote,
        documentId: c.document_id,
        documentTitle: c.document_title,
        versionNumber: c.version_number,
        pageStart: c.page_start,
        pageEnd: c.page_end,
        isCurrentVersion: c.is_current,
      })),
  }));
}

function plainText(result: AnswerResult): string {
  if (result.outcome === "not_found") return NOT_FOUND_TEXT;
  return result.statements
    .map((s) => `${s.format === "bullet" ? "- " : ""}${s.text} ${s.markers.map((m) => `[${m}]`).join("")}`)
    .join("\n");
}

export function chatRouter() {
  const r = Router();
  r.use(requireUser);

  const askLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: process.env.NODE_ENV === "test" ? 1000 : config.MAX_QUESTIONS_PER_MINUTE,
    keyGenerator: (req) => req.user?.id ?? "anon",
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "You are asking very fast. Please wait a moment." },
  });

  r.get("/conversations", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, title, updated_at AS "updatedAt" FROM conversations
       WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 100`,
      [currentUser(req).id],
    );
    res.json({ conversations: rows });
  });

  r.get("/conversations/:id", async (req, res) => {
    const user = currentUser(req);
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) throw notFound("Conversation not found.");
    const conv = await pool.query(
      `SELECT id, title, updated_at AS "updatedAt" FROM conversations WHERE id = $1 AND user_id = $2`,
      [id.data, user.id],
    );
    if (!conv.rows[0]) throw notFound("Conversation not found.");
    res.json({ conversation: conv.rows[0], messages: await loadMessages(user.id, id.data) });
  });

  r.delete("/conversations/:id", async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) throw notFound("Conversation not found.");
    const del = await pool.query("DELETE FROM conversations WHERE id = $1 AND user_id = $2", [
      id.data,
      currentUser(req).id,
    ]);
    if (!del.rowCount) throw notFound("Conversation not found.");
    res.json({ deleted: true });
  });

  // The surrounding chunk for a citation, for the source panel. Null once that version is replaced.
  r.get("/citations/:id", async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) throw notFound("Citation not found.");
    const { rows } = await pool.query(
      `SELECT c.quote, c.kind, c.document_id AS "documentId", c.document_title AS "documentTitle",
              c.version_number AS "versionNumber", c.page_start AS "pageStart", c.page_end AS "pageEnd",
              (c.version_id IS NOT NULL AND c.version_id = d.current_version_id) AS "isCurrentVersion",
              ch.content AS context, ch.section, dv.mime_type AS "mimeType"
       FROM citations c
       JOIN documents d ON d.id = c.document_id AND d.user_id = $2
       LEFT JOIN chunks ch ON ch.id = c.chunk_id AND ch.user_id = $2
       LEFT JOIN document_versions dv ON dv.id = d.current_version_id
       WHERE c.id = $1 AND c.user_id = $2`,
      [id.data, currentUser(req).id],
    );
    if (!rows[0]) throw notFound("Citation not found.");
    res.json({ citation: rows[0] });
  });

  r.post("/chat", askLimiter, async (req, res) => {
    const user = currentUser(req);
    const body = askBody.parse(req.body);

    const used = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM question_log WHERE user_id = $1 AND created_at > now() - interval '1 day'",
      [user.id],
    );
    if ((used.rows[0]?.n ?? 0) >= config.MAX_QUESTIONS_PER_DAY) {
      throw new HttpError(429, "You have reached today's question limit. Please try again tomorrow.");
    }

    let history: HistoryTurn[] = [];
    if (body.conversationId) {
      const conv = await pool.query("SELECT 1 FROM conversations WHERE id = $1 AND user_id = $2", [
        body.conversationId,
        user.id,
      ]);
      if (!conv.rows[0]) throw notFound("Conversation not found.");
      const prior = await pool.query<HistoryTurn>(
        `SELECT role, content FROM (
           SELECT role, content, created_at FROM messages
           WHERE conversation_id = $1 AND user_id = $2 AND content <> ''
           ORDER BY created_at DESC LIMIT 6
         ) t ORDER BY created_at`,
        [body.conversationId, user.id],
      );
      history = prior.rows;
    }

    const started = Date.now();
    let result: AnswerResult;
    try {
      result = await answerQuestion(pool, user.id, body.question, history, body.documentIds ?? null);
    } catch (err) {
      log.error("answer failed", { userId: user.id, error: (err as Error).message });
      if (err instanceof ProviderUnavailableError) {
        throw new HttpError(503, "The AI service is busy right now. Please try again in a minute.");
      }
      throw new HttpError(502, "The AI service did not respond. Please try again.");
    }
    log.info("answered", {
      userId: user.id,
      outcome: result.outcome,
      retrieved: result.retrievedCount,
      citations: result.citations.length,
      removed: result.removed.length,
      ms: Date.now() - started,
    });

    const { conversationId, ids } = await tx(async (c) => {
      // The model takes a few seconds. A cited document may have been deleted, or replaced by a
      // new version, in the meantime. Lock the cited documents; if one is gone, store nothing
      // taken from it (the answer is kept only as "removed").
      const citedDocs = [...new Set(result.citations.map((x) => x.source.documentId))];
      let citedDocDeleted = false;
      if (citedDocs.length) {
        const live = await c.query(
          "SELECT id FROM documents WHERE id = ANY($1::uuid[]) AND user_id = $2 FOR SHARE",
          [citedDocs, user.id],
        );
        citedDocDeleted = live.rowCount !== citedDocs.length;
      }

      let conversationId = body.conversationId;
      if (conversationId) {
        const conv = await c.query("SELECT 1 FROM conversations WHERE id = $1 AND user_id = $2 FOR UPDATE", [
          conversationId,
          user.id,
        ]);
        if (!conv.rows[0]) throw notFound("This conversation was deleted.");
      }
      if (!conversationId) {
        const conv = await c.query<{ id: string }>(
          "INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING id",
          [user.id, body.question.replace(/\s+/g, " ").slice(0, 80)],
        );
        conversationId = conv.rows[0]!.id;
      } else {
        await c.query("UPDATE conversations SET updated_at = now() WHERE id = $1", [conversationId]);
      }
      await c.query("INSERT INTO question_log (user_id) VALUES ($1)", [user.id]);
      const q = await c.query<{ id: string }>(
        "INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($1, $2, 'user', $3) RETURNING id",
        [conversationId, user.id, body.question],
      );
      const a = await c.query<{ id: string }>(
        `INSERT INTO messages (conversation_id, user_id, role, content, outcome, answer, created_at)
         VALUES ($1, $2, 'assistant', $3, $4, $5, now() + interval '1 millisecond') RETURNING id`,
        citedDocDeleted
          ? [conversationId, user.id, "", "redacted", null]
          : [
          conversationId,
          user.id,
          plainText(result),
          result.outcome,
          {
            statements: result.statements,
            missing: result.missing,
            withheld: result.withheld,
            removedCount: result.removed.length,
          },
        ],
      );
      const answerId = a.rows[0]!.id;
      for (const cite of citedDocDeleted ? [] : result.citations) {
        // A version swap mid-answer deletes the old chunks; keep the citation, without its chunk.
        await c.query(
          `INSERT INTO citations (message_id, user_id, document_id, version_id, chunk_id, kind, marker, quote,
                                  document_title, version_number, page_start, page_end)
           VALUES ($1, $2, $3, $4, (SELECT id FROM chunks WHERE id = $5), $6, $7, $8, $9, $10, $11, $12)`,
          [
            answerId,
            user.id,
            cite.source.documentId,
            cite.source.versionId,
            cite.source.chunkId,
            cite.kind,
            cite.marker,
            cite.quote,
            cite.source.documentTitle,
            cite.source.versionNumber,
            cite.pageStart,
            cite.pageEnd,
          ],
        );
      }
      return { conversationId, ids: [q.rows[0]!.id, answerId] };
    });

    res.json({ conversationId, messages: await loadMessages(user.id, conversationId, ids) });
  });

  return r;
}
