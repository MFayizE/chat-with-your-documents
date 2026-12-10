"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Check, ChevronDown, FileSearch, Files, Loader2, LogOut, Menu as MenuIcon, MessageSquarePlus, Quote, Trash2, Upload, UserRound, X } from "lucide-react";
import { api, ApiError, plural, type Citation, type Conversation, type Doc, type Message, type User } from "@/lib/api";
import { AssistantMessage } from "./answer";
import { DocumentsPanel } from "./documents-panel";
import { Logo } from "./logo";
import { SourcePanel } from "./source-panel";
import { Menu, MenuItem, useChoice } from "./ui";

type Pending = { question: string; error: string | null; documentIds: string[] | null };

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [scope, setScope] = useState<string[]>([]);
  const [source, setSource] = useState<Citation | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const toastId = useRef(0);
  // Several notices can arrive at once (for example one per rejected file); show them all.
  const setToast = useCallback((text: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-3), { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 7000);
  }, []);
  const { choose, element: dialog } = useChoice();
  const bottom = useRef<HTMLDivElement>(null);
  const jump = useRef(false);

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace("/login");
      else setToast(err instanceof ApiError ? err.message : "Something went wrong.");
    },
    [router, setToast],
  );

  const refreshDocs = useCallback(() => api.documents().then((r) => setDocs(r.documents)).catch(handleAuthError), [handleAuthError]);
  const refreshConversations = useCallback(
    () => api.conversations().then((r) => setConversations(r.conversations)).catch(handleAuthError),
    [handleAuthError],
  );

  useEffect(() => {
    api
      .me()
      .then((r) => {
        setUser(r.user);
        void refreshDocs();
        void refreshConversations();
      })
      .catch(() => router.replace("/login"));
  }, [router, refreshDocs, refreshConversations]);

  // Poll while anything is indexing.
  const indexing = docs?.some((d) => d.pending && (d.pending.status === "queued" || d.pending.status === "processing"));
  useEffect(() => {
    if (!indexing) return;
    const t = setInterval(() => void refreshDocs(), 2000);
    return () => clearInterval(t);
  }, [indexing, refreshDocs]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: jump.current ? "instant" : "smooth", block: "end" });
    jump.current = false;
  }, [messages, pending]);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setNavOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navOpen]);

  const readyDocs = useMemo(() => (docs ?? []).filter((d) => d.current), [docs]);

  async function openConversation(id: string) {
    setNavOpen(false);
    setSource(null);
    setPending(null);
    setActiveId(id);
    try {
      const r = await api.conversation(id);
      jump.current = true;
      setMessages(r.messages);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setActiveId(null);
        setMessages([]);
        void refreshConversations();
      }
      handleAuthError(err);
    }
  }

  function newChat() {
    setNavOpen(false);
    setSource(null);
    setPending(null);
    setActiveId(null);
    setMessages([]);
  }

  async function ask(question: string, documentIds: string[] | null) {
    const q = question.trim();
    if (!q || (pending && !pending.error)) return;
    setPending({ question: q, error: null, documentIds });
    try {
      const r = await api.ask(q, activeId, documentIds);
      setActiveId(r.conversationId);
      setMessages((m) => [...m, ...r.messages]);
      setPending(null);
      void refreshConversations();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return handleAuthError(err);
      if (err instanceof ApiError && err.status === 404 && activeId) {
        setActiveId(null);
        setMessages([]);
        void refreshConversations();
      }
      setPending({ question: q, error: err instanceof ApiError ? err.message : "Something went wrong.", documentIds });
    }
  }

  async function removeConversation(c: Conversation) {
    const pick = await choose({
      title: "Delete this conversation?",
      body: `"${c.title}" and its answers will be deleted.`,
      choices: [{ label: "Delete", value: "delete", tone: "danger" }],
    });
    if (!pick) return;
    try {
      await api.deleteConversation(c.id);
      if (c.id === activeId) newChat();
      void refreshConversations();
    } catch (err) {
      handleAuthError(err);
    }
  }

  async function logout() {
    await api.logout().catch(() => undefined);
    router.replace("/login");
  }

  async function deleteAccount() {
    const pick = await choose({
      title: "Delete your account?",
      body: "This permanently deletes your account, every document and file, the search index and all conversations. It cannot be undone.",
      input: { label: "Confirm with your password", type: "password" },
      choices: [{ label: "Delete everything", value: "delete", tone: "danger" }],
    });
    if (!pick) return;
    try {
      await api.deleteAccount(pick.text);
      router.replace("/signup");
    } catch (err) {
      handleAuthError(err);
    }
  }

  function onDocDeleted(id: string) {
    setScope((s) => s.filter((x) => x !== id));
    if (source?.documentId === id) setSource(null);
    void refreshDocs();
    if (activeId) void openConversation(activeId);
  }

  if (!user || docs === null) {
    return (
      <div className="flex h-full items-center justify-center text-stone-500">
        <Loader2 className="size-5 animate-spin" aria-label="Loading" />
      </div>
    );
  }

  const sidebar = (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-3 scrollbar-thin">
      <div className="flex items-center justify-between px-1 pt-1">
        <Logo small />
        <button className="rounded p-1 md:hidden" onClick={() => setNavOpen(false)} aria-label="Close menu">
          <X className="size-5" aria-hidden />
        </button>
      </div>
      <DocumentsPanel
        docs={docs}
        onChanged={refreshDocs}
        onDeleted={onDocDeleted}
        onAsk={(q, id) => {
          setScope([id]);
          setNavOpen(false);
          void ask(q, [id]);
        }}
        onScope={(id) => {
          setScope([id]);
          setNavOpen(false);
        }}
        notify={setToast}
      />
      <section aria-label="Conversations">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Conversations</h2>
          <button onClick={newChat} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium hover:bg-stone-200 dark:hover:bg-stone-800">
            <MessageSquarePlus className="size-3.5" aria-hidden /> New
          </button>
        </div>
        <ul className="mt-2 space-y-0.5">
          {conversations.map((c) => (
            <li key={c.id} className={`group flex items-center rounded-lg ${c.id === activeId ? "bg-stone-200 dark:bg-stone-800" : "hover:bg-stone-100 dark:hover:bg-stone-900"}`}>
              <button onClick={() => void openConversation(c.id)} className="min-w-0 flex-1 truncate px-2 py-1.5 text-left text-sm" title={c.title}>
                {c.title}
              </button>
              <button
                onClick={() => void removeConversation(c)}
                aria-label={`Delete conversation ${c.title}`}
                className="mr-1 rounded p-1 text-stone-400 opacity-0 hover:text-red-600 focus:opacity-100 group-hover:opacity-100"
              >
                <Trash2 className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
          {!conversations.length && <li className="px-2 text-xs text-stone-500">No conversations yet.</li>}
        </ul>
      </section>
      <div className="mt-auto border-t border-stone-200 pt-3 dark:border-stone-800">
        <Menu
          align="left"
          trigger={(toggle) => (
            <button onClick={toggle} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-stone-100 dark:hover:bg-stone-900">
              <UserRound className="size-4 text-stone-500" aria-hidden />
              <span className="truncate">{user.email}</span>
            </button>
          )}
        >
          {(close) => (
            <>
              <MenuItem onClick={() => (close(), void logout())}>
                <LogOut className="size-4" aria-hidden /> Sign out
              </MenuItem>
              <MenuItem danger onClick={() => (close(), void deleteAccount())}>
                <Trash2 className="size-4" aria-hidden /> Delete account and all data
              </MenuItem>
            </>
          )}
        </Menu>
      </div>
    </div>
  );

  const activeTitle = conversations.find((c) => c.id === activeId)?.title ?? null;
  const firstIndexing = (docs ?? []).filter((d) => !d.current && d.pending && d.pending.status !== "failed");
  const newVersions = (docs ?? []).filter((d) => d.current && d.pending && d.pending.status !== "failed");
  const notice = [
    firstIndexing.length > 0 &&
      `${plural(firstIndexing.length, "document")} still indexing ${firstIndexing.length === 1 ? "is" : "are"} not searched yet.`,
    newVersions.length > 0 &&
      `${newVersions.length === 1 ? `A new version of ${newVersions[0]!.title} is` : `New versions of ${newVersions.length} documents are`} indexing; answers use the current version until ${newVersions.length === 1 ? "it is" : "they are"} ready.`,
  ]
    .filter(Boolean)
    .join(" ");

  const suggestions = readyDocs.flatMap((d) => d.current!.suggestedQuestions.slice(0, 2).map((q) => ({ q, id: d.id }))).slice(0, 6);
  // A scoped document may have been deleted (here or in another tab); never send its id.
  const validScope = scope.filter((id) => readyDocs.some((d) => d.id === id));
  const scopeIds = validScope.length ? validScope : null;

  return (
    <div className="flex h-full">
      {dialog}
      {/* One sidebar: a drawer on small screens, a static column from md up. */}
      <aside
        className={`fixed inset-y-0 z-40 w-80 max-w-[85%] shrink-0 border-r border-stone-200 bg-stone-50 transition-[left] duration-200 md:static md:max-w-none dark:border-stone-800 dark:bg-stone-950 ${navOpen ? "left-0 shadow-xl" : "-left-80 md:left-0"}`}
      >
        {sidebar}
      </aside>
      {navOpen && <button className="fixed inset-0 z-30 bg-black/40 md:hidden" aria-label="Close menu" onClick={() => setNavOpen(false)} />}

      <main className="flex min-w-0 flex-1 flex-col">
        <header
          className={`flex h-12 shrink-0 items-center gap-2 border-b border-stone-200 px-3 dark:border-stone-800 ${activeId || messages.length || pending ? "" : "md:hidden"}`}
        >
          <button onClick={() => setNavOpen(true)} className="rounded p-1 md:hidden" aria-label="Open documents and conversations">
            <MenuIcon className="size-5" aria-hidden />
          </button>
          <h2 className="min-w-0 flex-1 truncate text-sm font-medium" title={activeTitle ?? undefined}>
            {activeTitle ?? (messages.length || pending ? "New conversation" : <span className="md:hidden"><Logo small /></span>)}
          </h2>
          {(activeId || messages.length > 0) && (
            <button
              onClick={newChat}
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-900"
            >
              <MessageSquarePlus className="size-3.5" aria-hidden /> New chat
            </button>
          )}
        </header>

        <div className="scrollbar-thin flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-4 py-6">
            {!messages.length && !pending && (
              <EmptyState
                hasDocs={readyDocs.length > 0}
                indexing={!!indexing}
                suggestions={suggestions}
                onAsk={(q, id) => {
                  setScope([id]);
                  void ask(q, [id]);
                }}
                onOpenNav={() => setNavOpen(true)}
              />
            )}
            <div className="space-y-6" aria-live="polite" aria-busy={!!pending && !pending.error}>
              {messages.map((m) =>
                m.role === "user" ? (
                  <UserBubble key={m.id} text={m.content} />
                ) : (
                  <AssistantMessage key={m.id} message={m} onCite={setSource} />
                ),
              )}
              {pending && (
                <>
                  <UserBubble text={pending.question} />
                  {pending.error ? (
                    <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
                      {pending.error}{" "}
                      <button className="font-medium underline" onClick={() => void ask(pending.question, pending.documentIds)}>
                        Try again
                      </button>
                    </div>
                  ) : (
                    <p className="flex items-center gap-2 text-sm text-stone-500">
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                      Searching your documents and checking every quote...
                    </p>
                  )}
                </>
              )}
            </div>
            <div ref={bottom} />
          </div>
        </div>

        <Composer
          notice={notice}
          disabled={!readyDocs.length || (!!pending && !pending.error)}
          placeholder={readyDocs.length ? "Ask a question about your documents" : "Upload a document to start asking"}
          docs={readyDocs}
          scope={scope}
          setScope={setScope}
          onSend={(q) => void ask(q, scopeIds)}
        />
      </main>

      {source && (
        <div className="fixed inset-0 z-40 lg:static lg:z-auto lg:w-[26rem] lg:shrink-0 lg:border-l lg:border-stone-200 dark:lg:border-stone-800">
          <SourcePanel citation={source} onClose={() => setSource(null)} />
        </div>
      )}

      {toasts.length > 0 && (
        <div className="fixed bottom-24 left-1/2 z-50 flex w-[min(32rem,calc(100%-2rem))] -translate-x-1/2 flex-col gap-2" role="status">
          {toasts.map((t) => (
            <div key={t.id} className="flex items-start gap-3 rounded-lg bg-stone-900 px-4 py-3 text-sm text-white shadow-lg dark:bg-stone-100 dark:text-stone-900">
              <span className="flex-1">{t.text}</span>
              <button onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))} aria-label="Dismiss" className="opacity-70 hover:opacity-100">
                <X className="size-4" aria-hidden />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-stone-900 px-4 py-2 text-[15px] text-white dark:bg-stone-100 dark:text-stone-900">{text}</p>
    </div>
  );
}

function EmptyState({
  hasDocs,
  indexing,
  suggestions,
  onAsk,
  onOpenNav,
}: {
  hasDocs: boolean;
  indexing: boolean;
  suggestions: { q: string; id: string }[];
  onAsk: (q: string, id: string) => void;
  onOpenNav: () => void;
}) {
  return (
    <div className="py-10 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">{hasDocs ? "Ask about your documents" : "Start by uploading a document"}</h1>
      <p className="mx-auto mt-2 max-w-md text-sm text-stone-600 dark:text-stone-400">
        Answers come only from your documents. Each one shows the exact words it is based on, and if the answer is not
        there, you will be told so instead of getting a guess.
      </p>
      {!hasDocs && !indexing && (
        <ol className="mx-auto mt-8 grid max-w-2xl gap-3 text-left text-sm sm:grid-cols-3">
          {[
            { icon: Upload, title: "Upload", body: "PDF, Word, text or Markdown, up to 25 MB. Long files with tables are fine." },
            { icon: FileSearch, title: "Ask", body: "Plain questions, across all documents or just one. Follow-ups work too." },
            { icon: Quote, title: "Check", body: "Every answer quotes the exact words and page. Click a quote to see it in context." },
          ].map(({ icon: Icon, title, body }, i) => (
            <li key={title} className="rounded-xl border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
              <p className="flex items-center gap-2 font-medium">
                <Icon className="size-4 text-amber-600" aria-hidden />
                {i + 1}. {title}
              </p>
              <p className="mt-1 text-xs text-stone-600 dark:text-stone-400">{body}</p>
            </li>
          ))}
        </ol>
      )}
      {!hasDocs && (
        <p className="mt-6 text-sm text-stone-500">
          {indexing ? "Your document is being indexed. This usually takes a few seconds." : "Use Upload in the sidebar. PDF, Word, text and Markdown files work."}
          <button onClick={onOpenNav} className="ml-1 underline md:hidden">
            Open sidebar
          </button>
        </p>
      )}
      {suggestions.length > 0 && (
        <div className="mx-auto mt-8 grid max-w-2xl gap-2 sm:grid-cols-2">
          {suggestions.map((s) => (
            <button
              key={s.q}
              onClick={() => onAsk(s.q, s.id)}
              className="rounded-xl border border-stone-200 bg-white px-4 py-3 text-left text-sm hover:border-stone-400 dark:border-stone-800 dark:bg-stone-900 dark:hover:border-stone-600"
            >
              {s.q}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Composer({
  notice,
  disabled,
  placeholder,
  docs,
  scope,
  setScope,
  onSend,
}: {
  notice: string;
  disabled: boolean;
  placeholder: string;
  docs: Doc[];
  scope: string[];
  setScope: (s: string[]) => void;
  onSend: (q: string) => void;
}) {
  const [text, setText] = useState("");
  const send = () => {
    if (disabled || !text.trim()) return;
    onSend(text);
    setText("");
  };
  const valid = scope.filter((id) => docs.some((d) => d.id === id));
  const label = valid.length === 0 ? "All documents" : valid.length === 1 ? docs.find((d) => d.id === valid[0])!.title : `${valid.length} documents`;

  return (
    <div className="border-t border-stone-200 bg-stone-50/80 px-4 pb-4 pt-3 backdrop-blur dark:border-stone-800 dark:bg-stone-950/80">
      <div className="mx-auto max-w-3xl">
        {notice && (
          <p className="mb-2 flex items-center gap-1.5 text-xs text-sky-700 dark:text-sky-400" role="status">
            <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
            {notice}
          </p>
        )}
        <div className="mb-2 flex items-center gap-2 text-xs text-stone-500">
          <span>Searching:</span>
          <Menu
            align="left"
            trigger={(toggle) => (
              <button onClick={toggle} disabled={!docs.length} className="inline-flex max-w-64 items-center gap-1 rounded-md border border-stone-300 px-2 py-0.5 text-stone-700 hover:bg-white disabled:opacity-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-900">
                <Files className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{label}</span>
                <ChevronDown className="size-3.5 shrink-0" aria-hidden />
              </button>
            )}
          >
            {(close) => (
              <div className="max-h-72 overflow-y-auto">
                <MenuItem onClick={() => (setScope([]), close())}>
                  <Check className={`size-4 ${valid.length === 0 ? "" : "invisible"}`} aria-hidden /> All documents
                </MenuItem>
                {docs.map((d) => {
                  const on = valid.includes(d.id);
                  return (
                    <MenuItem key={d.id} onClick={() => setScope(on ? valid.filter((x) => x !== d.id) : [...valid, d.id])}>
                      <Check className={`size-4 shrink-0 ${on ? "" : "invisible"}`} aria-hidden />
                      <span className="truncate">{d.title}</span>
                    </MenuItem>
                  );
                })}
              </div>
            )}
          </Menu>
          {valid.length > 0 && (
            <button onClick={() => setScope([])} className="underline">
              Clear
            </button>
          )}
        </div>
        <div className="flex items-end gap-2 rounded-2xl border border-stone-300 bg-white p-2 shadow-sm focus-within:border-stone-500 dark:border-stone-700 dark:bg-stone-900">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            rows={1}
            maxLength={2000}
            placeholder={placeholder}
            aria-label="Question"
            className="max-h-40 min-h-[2.5rem] flex-1 resize-none bg-transparent px-2 py-2 text-[15px] outline-none [field-sizing:content] placeholder:text-stone-400"
          />
          <button
            onClick={send}
            disabled={disabled || !text.trim()}
            aria-label="Send"
            className="flex size-9 items-center justify-center rounded-xl bg-stone-900 text-white hover:bg-stone-700 disabled:opacity-40 dark:bg-stone-100 dark:text-stone-900"
          >
            <ArrowUp className="size-4" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}
