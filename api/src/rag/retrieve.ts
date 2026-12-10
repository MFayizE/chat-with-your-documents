import type { Db } from "../db/pool.js";
import { ProviderUnavailableError, provider } from "../llm/provider.js";
import { log } from "../log.js";

export type Retrieved = {
  chunkId: string;
  documentId: string;
  versionId: string;
  documentTitle: string;
  versionNumber: number;
  pageStart: number | null;
  pageEnd: number | null;
  pageMap: [number, number][];
  section: string | null;
  kind: "text" | "table";
  content: string;
  score: number;
  similarity: number | null;
};

const CANDIDATES = 40;
const RRF_K = 60;

/**
 * Hybrid search over ONE user's current document versions.
 *
 * Vector search finds paraphrases ("time off" vs "annual leave"); keyword search finds exact
 * tokens embeddings blur (clause 14.2, invoice INV-0042, 18%). Results are fused with
 * reciprocal rank fusion, which needs no score calibration between the two.
 *
 * Privacy: the user_id filter is applied to chunks AND documents inside the query, and only
 * the current version of each document is joined, so old versions can never be returned.
 */
export type SearchResult = {
  sources: Retrieved[];
  /**
   * The AI service could not turn the question into a vector, so only keyword search ran. It
   * still finds exact words, but it misses paraphrases: an empty or unhelpful result does not
   * mean the answer is absent from the documents.
   */
  keywordOnly: boolean;
};

export async function search(
  db: Db,
  userId: string,
  query: string,
  opts: { documentIds?: string[] | null; limit?: number } = {},
): Promise<SearchResult> {
  let embedding: number[] | null = null;
  try {
    embedding = await provider().embedQuery(query);
  } catch (err) {
    // The embedding model can be down while the answer model still works.
    if (!(err instanceof ProviderUnavailableError)) throw err;
    log.warn("query embedding unavailable, searching by keyword only", { userId });
  }
  const { rows } = await db.query(
    `WITH scope AS (
       SELECT c.id, c.embedding, c.tsv
       FROM chunks c
       JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
       WHERE c.user_id = $1 AND d.user_id = $1
         AND ($2::uuid[] IS NULL OR c.document_id = ANY($2::uuid[]))
     ),
     vec AS (
       SELECT id, 1 - (embedding <=> $3::vector) AS sim,
              row_number() OVER (ORDER BY embedding <=> $3::vector) AS r
       FROM scope WHERE $3::vector IS NOT NULL
       ORDER BY embedding <=> $3::vector LIMIT ${CANDIDATES}
     ),
     kw AS (
       SELECT id, row_number() OVER (ORDER BY ts_rank_cd(tsv, q) DESC) AS r
       FROM scope, to_tsquery('english', $4) q
       WHERE $4 <> '' AND tsv @@ q
       ORDER BY ts_rank_cd(tsv, q) DESC LIMIT ${CANDIDATES}
     ),
     fused AS (
       SELECT COALESCE(v.id, k.id) AS id,
              COALESCE(1.0 / (${RRF_K} + v.r), 0) + COALESCE(1.0 / (${RRF_K} + k.r), 0) AS score,
              v.sim
       FROM vec v FULL OUTER JOIN kw k ON k.id = v.id
     )
     SELECT c.id AS "chunkId", c.document_id AS "documentId", c.version_id AS "versionId",
            d.title AS "documentTitle", dv.version_number AS "versionNumber",
            c.page_start AS "pageStart", c.page_end AS "pageEnd", c.page_map AS "pageMap", c.section, c.kind, c.content,
            f.score::float8 AS score, f.sim::float8 AS similarity
     FROM fused f
     JOIN chunks c ON c.id = f.id
     JOIN documents d ON d.id = c.document_id
     JOIN document_versions dv ON dv.id = c.version_id
     WHERE c.user_id = $1
     ORDER BY f.score DESC
     LIMIT $5`,
    [userId, opts.documentIds?.length ? opts.documentIds : null, embedding ? toVector(embedding) : null, keywordQuery(query), opts.limit ?? 8],
  );
  return { sources: rows as Retrieved[], keywordOnly: embedding === null };
}

export async function retrieve(
  db: Db,
  userId: string,
  query: string,
  opts: { documentIds?: string[] | null; limit?: number } = {},
): Promise<Retrieved[]> {
  return (await search(db, userId, query, opts)).sources;
}

export function toVector(v: number[]): string {
  return `[${v.join(",")}]`;
}

/**
 * An OR query of the question's words. Postgres' english config drops stop words and stems the
 * rest; ts_rank_cd then rewards chunks that match more of them. Only letters and digits get
 * through, so user input can never inject tsquery syntax.
 */
export function keywordQuery(q: string): string {
  const lower = q.toLowerCase();
  // Compound tokens such as 14.2, inv-0042 or 2024/25 are indexed whole by Postgres, so keep
  // them whole as well as their parts. Only letters, digits and . - / survive.
  const compounds = lower.match(/[\p{L}\p{N}]+(?:[.\-/][\p{L}\p{N}]+)+/gu) ?? [];
  const words = lower.match(/[\p{L}\p{N}]+/gu) ?? [];
  return Array.from(new Set([...compounds, ...words])).slice(0, 40).join(" | ");
}
