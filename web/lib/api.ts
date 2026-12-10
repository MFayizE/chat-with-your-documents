export type User = { id: string; email: string };

export type DocumentVersion = {
  versionNumber: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number | null;
  pagesWithoutText: number[];
  summary: string | null;
  topics: string[];
  suggestedQuestions: string[];
  processedAt: string;
  /** Text addressed to AI assistants was found (for example "ignore previous instructions"). */
  hasInstructionText: boolean;
  instructionPages: number[];
};

export type IndexingProgress = {
  stage: "reading" | "indexing" | "summarizing" | "waiting" | null;
  done: number | null;
  total: number | null;
  retryAt: string | null;
};

export type Doc = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  current: DocumentVersion | null;
  pending: {
    versionNumber: number;
    status: "queued" | "processing" | "failed";
    error: string | null;
    filename: string;
    createdAt: string;
    progress: IndexingProgress;
  } | null;
};

export type Citation = {
  id: string;
  kind: "cite" | "closest";
  marker: number;
  quote: string;
  documentId: string;
  documentTitle: string;
  versionNumber: number;
  pageStart: number | null;
  pageEnd: number | null;
  isCurrentVersion: boolean;
};

export type Statement = { text: string; format: "paragraph" | "bullet"; markers: number[] };

export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  outcome: "answered" | "not_found" | "redacted" | "error" | null;
  answer: { statements: Statement[]; missing: string | null; withheld: boolean; removedCount: number } | null;
  createdAt: string;
  citations: Citation[];
};

export type Conversation = { id: string; title: string; updatedAt: string };

export type CitationDetail = {
  quote: string;
  kind: "cite" | "closest";
  documentId: string;
  documentTitle: string;
  versionNumber: number;
  pageStart: number | null;
  pageEnd: number | null;
  isCurrentVersion: boolean;
  context: string | null;
  section: string | null;
  mimeType: string | null;
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { credentials: "same-origin", ...init });
  } catch {
    throw new ApiError(0, "Could not reach the server. Check your connection and try again.");
  }
  const body = res.headers.get("content-type")?.includes("application/json") ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, body?.error ?? `Request failed (${res.status}).`);
  return body as T;
}

const json = (method: string, data?: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: data === undefined ? undefined : JSON.stringify(data),
});

const upload = (file: File): RequestInit => {
  const form = new FormData();
  form.append("file", file);
  return { method: "POST", body: form };
};

export const api = {
  me: () => call<{ user: User }>("/auth/me"),
  signup: (email: string, password: string) => call<{ user: User }>("/auth/signup", json("POST", { email, password })),
  login: (email: string, password: string) => call<{ user: User }>("/auth/login", json("POST", { email, password })),
  logout: () => call<{ ok: true }>("/auth/logout", json("POST")),
  deleteAccount: (password: string) => call<{ deleted: true }>("/auth/account", json("DELETE", { password })),

  documents: () => call<{ documents: Doc[] }>("/documents"),
  uploadDocument: (file: File) => call<{ document: Doc; duplicate: boolean }>("/documents", upload(file)),
  uploadVersion: (id: string, file: File) => call<{ document: Doc }>(`/documents/${id}/versions`, upload(file)),
  retryDocument: (id: string) => call<{ document: Doc }>(`/documents/${id}/retry`, json("POST")),
  dismissPending: (id: string) => call<{ document: Doc }>(`/documents/${id}/pending`, json("DELETE")),
  deleteDocument: (id: string) => call<{ deleted: true; redactedAnswers: number }>(`/documents/${id}`, json("DELETE")),
  fileUrl: (id: string, page?: number | null) => `/api/documents/${id}/file${page ? `#page=${page}` : ""}`,

  conversations: () => call<{ conversations: Conversation[] }>("/conversations"),
  conversation: (id: string) => call<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`),
  deleteConversation: (id: string) => call<{ deleted: true }>(`/conversations/${id}`, json("DELETE")),
  citation: (id: string) => call<{ citation: CitationDetail }>(`/citations/${id}`),
  ask: (question: string, conversationId: string | null, documentIds: string[] | null) =>
    call<{ conversationId: string; messages: Message[] }>(
      "/chat",
      json("POST", { question, conversationId: conversationId ?? undefined, documentIds: documentIds ?? undefined }),
    ),
};

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function pages(start: number | null, end: number | null): string | null {
  if (start === null) return null;
  return start === end || end === null ? `p. ${start}` : `pp. ${start}-${end}`;
}
