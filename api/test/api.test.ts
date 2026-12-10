import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { pool } from "../src/db/pool.js";
import { processNext } from "../src/ingest/worker.js";
import { FakeProvider } from "../src/llm/fake.js";
import { setProvider } from "../src/llm/provider.js";
import { retrieve } from "../src/rag/retrieve.js";

/**
 * End-to-end over HTTP against a real Postgres + pgvector, with a fake model.
 * The fake "model" answers by quoting the source line that contains `needle`, which lets the
 * tests control exactly what an answer would be built from.
 */
let needle = "";
setProvider(
  new FakeProvider((req) => {
    if ("summary" in ((req.schema.properties as object) ?? {})) {
      return { summary: "A leave policy.", topics: ["leave"], questions: ["How many days of annual leave?"] };
    }
    if (req.tier === "fast") return { question: req.prompt.split("Latest message: ")[1] ?? "" };
    const sources = [...req.prompt.matchAll(/<source id="(\d+)"[^>]*>\n([\s\S]*?)\n<\/source>/g)];
    const hit = sources.find((m) => m[2]!.includes(needle));
    if (!needle || !hit) return { answer_found: false, statements: [], missing: "" };
    const line = hit[2]!.split("\n").find((l) => l.includes(needle))!;
    return {
      answer_found: true,
      statements: [{ text: `The policy says: ${needle}.`, format: "paragraph", citations: [{ source: Number(hit[1]), quote: line }] }],
      missing: "",
    };
  }),
);

const app = createApp();
const policy = (days: number) =>
  Buffer.from(`# Leave policy\n\n| Leave type | Entitlement |\n|---|---|\n| Annual leave | ${days} days |\n| Sick leave | 10 days |\n\nUnused annual leave lapses on 31 March.\n`);

async function drainQueue() {
  while (await processNext()) {
    /* keep going */
  }
}

async function signup(email: string) {
  const agent = request.agent(app);
  await agent.post("/api/auth/signup").send({ email, password: "correct horse battery" }).expect(201);
  return agent;
}

const count = async (sql: string, params: unknown[]) =>
  (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params)).rows[0]!.n;

let alice: request.Agent;
let bob: request.Agent;
let docId: string;
let aliceId: string;
let bobId: string;
let firstConversation: string;

beforeAll(async () => {
  alice = await signup("alice@example.com");
  bob = await signup("bob@example.com");
  aliceId = (await alice.get("/api/auth/me")).body.user.id;
  bobId = (await bob.get("/api/auth/me")).body.user.id;
});

afterAll(async () => {
  await pool.end();
});

describe("auth", () => {
  it("rejects a duplicate email, a wrong password and anonymous access", async () => {
    await request(app).post("/api/auth/signup").send({ email: "ALICE@example.com", password: "whatever123" }).expect(409);
    await request(app).post("/api/auth/login").send({ email: "alice@example.com", password: "wrong-password" }).expect(401);
    await request(app).get("/api/documents").expect(401);
  });

  it("blocks state-changing requests from another origin", async () => {
    await alice.post("/api/chat").set("Origin", "https://evil.example").send({ question: "hi" }).expect(403);
  });
});

describe("upload, index and ask", () => {
  it("indexes an upload and answers from it with a verified citation", async () => {
    const up = await alice.post("/api/documents").attach("file", policy(18), "leave-policy.md").expect(202);
    docId = up.body.document.id;
    expect(up.body.document.pending.status).toBe("queued");
    await drainQueue();

    const list = await alice.get("/api/documents").expect(200);
    expect(list.body.documents[0].current).toMatchObject({ versionNumber: 1, summary: "A leave policy." });

    needle = "18 days";
    const res = await alice.post("/api/chat").send({ question: "How much annual leave do I get?" }).expect(200);
    firstConversation = res.body.conversationId;
    const answer = res.body.messages[1];
    expect(answer.outcome).toBe("answered");
    expect(answer.citations[0]).toMatchObject({ documentId: docId, versionNumber: 1, isCurrentVersion: true });
    expect(answer.citations[0].quote).toContain("Annual leave | 18 days");
  });

  it("says not found instead of answering when the model cannot quote a source", async () => {
    needle = "maternity bonus";
    const res = await alice.post("/api/chat").send({ question: "What is the maternity bonus?" }).expect(200);
    const answer = res.body.messages[1];
    expect(answer.outcome).toBe("not_found");
    expect(answer.citations.every((c: { kind: string }) => c.kind === "closest")).toBe(true);
  });

  it("does not index the same file twice", async () => {
    const again = await alice.post("/api/documents").attach("file", policy(18), "copy.md").expect(200);
    expect(again.body).toMatchObject({ duplicate: true, document: { id: docId } });
  });

  it("rejects files it cannot parse", async () => {
    await alice.post("/api/documents").attach("file", Buffer.from("MZ\x90\x00"), "tool.exe").expect(415);
  });
});

describe("privacy between users", () => {
  it("never lets another user see or touch a document, its file, chats or citations", async () => {
    expect((await bob.get("/api/documents").expect(200)).body.documents).toEqual([]);
    await bob.get(`/api/documents/${docId}/file`).expect(404);
    await bob.delete(`/api/documents/${docId}`).expect(404);
    await bob.post(`/api/documents/${docId}/versions`).attach("file", policy(99), "x.md").expect(404);
    await bob.get(`/api/conversations/${firstConversation}`).expect(404);
    await bob.post("/api/chat").send({ conversationId: firstConversation, question: "hi" }).expect(404);

    const convo = await alice.get(`/api/conversations/${firstConversation}`).expect(200);
    const citationId = convo.body.messages[1].citations[0].id;
    await bob.get(`/api/citations/${citationId}`).expect(404);
    await alice.get(`/api/citations/${citationId}`).expect(200);
  });

  it("never retrieves another user's chunks, even when asked for that document by id", async () => {
    needle = "18 days";
    const res = await bob.post("/api/chat").send({ question: "annual leave 18 days", documentIds: [docId] }).expect(200);
    expect(res.body.messages[1]).toMatchObject({ outcome: "not_found", citations: [] });
    expect(await retrieve(pool, bobId, "annual leave", { documentIds: [docId] })).toEqual([]);
    expect((await retrieve(pool, aliceId, "annual leave")).length).toBeGreaterThan(0);
  });
});

describe("new versions", () => {
  it("keeps answering from the current version until the new one is ready, then only from the new one", async () => {
    await alice.post(`/api/documents/${docId}/versions`).attach("file", policy(18), "same.md").expect(409);
    const up = await alice.post(`/api/documents/${docId}/versions`).attach("file", policy(20), "leave-policy-2026.md").expect(202);
    expect(up.body.document).toMatchObject({ current: { versionNumber: 1 }, pending: { versionNumber: 2, status: "queued" } });

    needle = "18 days";
    const before = await alice.post("/api/chat").send({ question: "annual leave days" }).expect(200);
    expect(before.body.messages[1].outcome).toBe("answered");

    await drainQueue();

    // Old version: no chunks, no stored file. Only v2 is searchable.
    expect(await count("chunks c JOIN document_versions v ON v.id = c.version_id WHERE v.version_number = 1 AND v.document_id = $1", [docId])).toBe(0);
    expect(await count("document_versions WHERE document_id = $1 AND file_data IS NOT NULL", [docId])).toBe(1);

    const stale = await alice.post("/api/chat").send({ question: "annual leave 18 days" }).expect(200);
    expect(stale.body.messages[1].outcome).toBe("not_found");

    needle = "20 days";
    const fresh = await alice.post("/api/chat").send({ question: "annual leave days" }).expect(200);
    expect(fresh.body.messages[1].citations[0]).toMatchObject({ versionNumber: 2, isCurrentVersion: true });

    // Answers given earlier are labeled as coming from an older version.
    const old = await alice.get(`/api/conversations/${firstConversation}`).expect(200);
    expect(old.body.messages[1].citations[0].isCurrentVersion).toBe(false);
  });
});

describe("delete", () => {
  it("removes the document, every version, chunk, vector, file and quote, and redacts answers that used it", async () => {
    const del = await alice.delete(`/api/documents/${docId}`).expect(200);
    // 3 answers cited it, and 2 "not found" replies showed passages from it as closest matches.
    expect(del.body.redactedAnswers).toBe(5);

    expect(await count("documents WHERE id = $1", [docId])).toBe(0);
    expect(await count("document_versions WHERE document_id = $1", [docId])).toBe(0);
    expect(await count("chunks WHERE document_id = $1", [docId])).toBe(0);
    expect(await count("citations WHERE document_id = $1", [docId])).toBe(0);
    await alice.get(`/api/documents/${docId}/file`).expect(404);

    const convo = await alice.get(`/api/conversations/${firstConversation}`).expect(200);
    const answers = convo.body.messages.filter((m: { role: string }) => m.role === "assistant");
    expect(answers.length).toBe(1);
    expect(await count("messages WHERE user_id = $1 AND role = 'assistant' AND outcome = 'redacted'", [aliceId])).toBe(5);
    for (const a of answers) {
      expect(a).toMatchObject({ outcome: "redacted", content: "", answer: null, citations: [] });
    }
    // No assistant message anywhere still holds text from the deleted file.
    expect(await count("messages WHERE user_id = $1 AND (content LIKE '%18 days%' OR content LIKE '%20 days%') AND role = 'assistant'", [aliceId])).toBe(0);
  });

  it("deletes the whole account and everything in it", async () => {
    await bob.post("/api/documents").attach("file", policy(12), "bob.md").expect(202);
    await drainQueue();
    // A wrong password is not an expired session: 403, so the app does not sign the user out.
    await bob.delete("/api/auth/account").send({ password: "wrong" }).expect(403);
    await bob.delete("/api/auth/account").send({ password: "correct horse battery" }).expect(200);
    expect(await count("documents WHERE user_id = $1", [bobId])).toBe(0);
    expect(await count("chunks WHERE user_id = $1", [bobId])).toBe(0);
    expect(await count("question_log WHERE user_id = $1", [bobId])).toBe(0);
    await bob.get("/api/auth/me").expect(401);
  });
});
