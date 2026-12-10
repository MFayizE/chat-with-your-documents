"use client";

import { useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ExternalLink,
  FileText,
  Loader2,
  MessageSquareText,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react";
import { api, ApiError, fileSize, plural, type Doc } from "@/lib/api";
import { Badge, Menu, MenuItem, useChoice } from "./ui";

const ACCEPT = ".pdf,.docx,.txt,.md,.markdown";
const SUPPORTED = /\.(pdf|docx|txt|md|markdown)$/i;
const MAX_MB = 25;

type Props = {
  docs: Doc[];
  onChanged: () => void;
  onDeleted: (id: string) => void;
  onAsk: (question: string, docId: string) => void;
  onScope: (docId: string) => void;
  notify: (msg: string) => void;
};

/** Checks that need no server round trip, so a wrong file fails fast with a useful message. */
function precheck(file: File): string | null {
  if (/\.doc$/i.test(file.name)) return `${file.name}: old Word (.doc) files are not supported. Save it as .docx or PDF and upload again.`;
  if (!SUPPORTED.test(file.name)) return `${file.name}: only PDF, Word (.docx), text and Markdown files are supported.`;
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > MAX_MB * 1024 * 1024) return `${file.name} is larger than ${MAX_MB} MB.`;
  return null;
}

export function DocumentsPanel({ docs, onChanged, onDeleted, onAsk, onScope, notify }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const versionTarget = useRef<Doc | null>(null);
  const [uploading, setUploading] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const { choose, element } = useChoice();

  async function uploadFiles(files: File[]) {
    for (const file of files) {
      const problem = precheck(file);
      if (problem) {
        notify(problem);
        continue;
      }
      // A file with the same name is most likely a newer version of that document.
      const same = docs.find((d) => d.title.toLowerCase() === file.name.toLowerCase());
      let target: Doc | null = null;
      if (same) {
        const pick = await choose({
          title: "Is this a new version?",
          body: (
            <>
              You already have <strong>{same.title}</strong>. Upload this file as its new version, so answers only come
              from the new one? Or keep both as separate documents?
            </>
          ),
          choices: [
            { label: "Keep both", value: "both", tone: "plain" },
            { label: "Replace with new version", value: "version", tone: "primary" },
          ],
        });
        if (!pick) continue;
        if (pick.value === "version") target = same;
      }
      await send(file, target);
    }
  }

  async function send(file: File, target: Doc | null) {
    const problem = precheck(file);
    if (problem) return notify(problem);
    setUploading((u) => [...u, file.name]);
    try {
      if (target) {
        await api.uploadVersion(target.id, file);
        notify(
          target.current
            ? `Indexing the new version of ${target.title}. Version ${target.current.versionNumber} keeps answering until it is ready.`
            : `Indexing the new version of ${target.title}.`,
        );
      } else {
        const res = await api.uploadDocument(file);
        if (res.duplicate) notify(`${file.name} is already uploaded as ${res.document.title}.`);
      }
      onChanged();
    } catch (err) {
      notify(err instanceof ApiError ? `${file.name}: ${err.message}` : `Could not upload ${file.name}.`);
    } finally {
      setUploading((u) => u.filter((n) => n !== file.name));
    }
  }

  async function remove(doc: Doc) {
    const pick = await choose({
      title: `Delete ${doc.title}?`,
      body: "This permanently removes the file, every version of it, its search index, and any chat answers that quoted it. It cannot be undone.",
      choices: [{ label: "Delete permanently", value: "delete", tone: "danger" }],
    });
    if (!pick) return;
    try {
      const res = await api.deleteDocument(doc.id);
      notify(
        res.redactedAnswers
          ? `Deleted. ${plural(res.redactedAnswers, "chat answer")} that used it ${res.redactedAnswers === 1 ? "was" : "were"} removed too.`
          : "Deleted.",
      );
      onDeleted(doc.id);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : "Could not delete the document.");
    }
  }

  async function retry(doc: Doc) {
    try {
      await api.retryDocument(doc.id);
      onChanged();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : "Could not retry.");
    }
  }

  async function dismiss(doc: Doc) {
    try {
      await api.dismissPending(doc.id);
      onChanged();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : "Could not dismiss the failed version.");
    }
  }

  return (
    <section
      aria-label="Documents"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void uploadFiles(Array.from(e.dataTransfer.files));
      }}
      className={`rounded-xl transition ${dragging ? "bg-amber-50 ring-2 ring-amber-400 dark:bg-amber-950/30" : ""}`}
    >
      {element}
      <div className="flex items-center justify-between px-1">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">
          Documents{docs.length > 0 && <span className="ml-1 font-normal normal-case tracking-normal">({docs.length})</span>}
        </h2>
        <button
          onClick={() => input.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-stone-700 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-stone-300"
        >
          <Upload className="size-3.5" aria-hidden /> Upload
        </button>
      </div>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        data-testid="upload-input"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void uploadFiles(files);
        }}
      />
      <input
        ref={versionInput}
        type="file"
        accept={ACCEPT}
        className="hidden"
        data-testid="version-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file && versionTarget.current) void send(file, versionTarget.current);
        }}
      />

      <ul className="mt-2 space-y-1">
        {uploading.map((name) => (
          <li key={name} className="flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-stone-500">
            <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden /> <span className="truncate">Uploading {name}</span>
          </li>
        ))}
        {docs.map((d) => (
          <DocItem
            key={d.id}
            doc={d}
            onAsk={onAsk}
            onScope={onScope}
            onNewVersion={() => {
              versionTarget.current = d;
              versionInput.current?.click();
            }}
            onDelete={() => void remove(d)}
            onRetry={() => void retry(d)}
            onDismiss={() => void dismiss(d)}
          />
        ))}
      </ul>
      {!docs.length && !uploading.length && (
        <button
          onClick={() => input.current?.click()}
          className="mt-2 w-full rounded-xl border border-dashed border-stone-300 px-4 py-6 text-center text-sm text-stone-500 hover:border-stone-400 hover:text-stone-700 dark:border-stone-700 dark:hover:text-stone-300"
        >
          Drop files here or click to upload
          <span className="mt-1 block text-xs">PDF, Word (.docx), text or Markdown, up to {MAX_MB} MB</span>
        </button>
      )}
    </section>
  );
}

function progressLabel(p: NonNullable<Doc["pending"]>): { text: string; percent: number | null } {
  const { stage, done, total, retryAt } = p.progress;
  if (p.status === "queued") {
    if (retryAt) {
      const at = new Date(retryAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      return { text: `AI service busy, retrying at ${at}`, percent: null };
    }
    return { text: "Waiting to start", percent: null };
  }
  if (stage === "indexing" && done !== null && total) {
    const percent = Math.min(99, Math.round((done / total) * 100));
    return { text: `Indexing ${percent}%`, percent };
  }
  if (stage === "summarizing") return { text: "Writing a summary", percent: 99 };
  return { text: "Reading the file", percent: null };
}

function DocItem({
  doc,
  onAsk,
  onScope,
  onNewVersion,
  onDelete,
  onRetry,
  onDismiss,
}: {
  doc: Doc;
  onAsk: Props["onAsk"];
  onScope: Props["onScope"];
  onNewVersion: () => void;
  onDelete: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const [open, setOpen] = useState(false);
  const cur = doc.current;
  const p = doc.pending;
  const working = p && (p.status === "queued" || p.status === "processing");
  const progress = working ? progressLabel(p) : null;

  return (
    <li className="group rounded-lg hover:bg-stone-100 dark:hover:bg-stone-900" data-testid="document">
      <div className="flex items-start gap-2 px-2 py-2">
        <FileText className="mt-0.5 size-4 shrink-0 text-stone-400" aria-hidden />
        <button onClick={() => setOpen((o) => !o)} className="min-w-0 flex-1 text-left" aria-expanded={open} disabled={!cur}>
          <span className="flex items-center gap-1 text-sm font-medium">
            <span className="truncate" title={doc.title}>
              {doc.title}
            </span>
            {cur && <ChevronDown className={`size-3.5 shrink-0 text-stone-400 transition ${open ? "rotate-180" : ""}`} aria-hidden />}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-stone-500">
            {cur && <span>v{cur.versionNumber}</span>}
            {cur?.pageCount ? <span>· {plural(cur.pageCount, "page")}</span> : null}
            {working && (
              <Badge tone="blue">
                <Loader2 className="size-3 animate-spin" aria-hidden />
                {cur ? `v${p.versionNumber}: ${progress!.text}` : progress!.text}
              </Badge>
            )}
            {p?.status === "failed" && <Badge tone="red">{cur ? `v${p.versionNumber} failed` : "Failed"}</Badge>}
            {cur && !working && p?.status !== "failed" && <Badge tone="green">Ready</Badge>}
            {cur?.hasInstructionText && (
              <span title="Contains text addressed to AI assistants" className="inline-flex text-amber-600 dark:text-amber-400">
                <ShieldAlert className="size-3.5" aria-label="Contains text addressed to AI assistants" />
              </span>
            )}
          </span>
        </button>
        <Menu
          trigger={(toggle) => (
            <button onClick={toggle} aria-label={`Actions for ${doc.title}`} className="rounded p-1 text-stone-400 hover:bg-stone-200 hover:text-stone-700 dark:hover:bg-stone-800">
              <MoreHorizontal className="size-4" aria-hidden />
            </button>
          )}
        >
          {(close) => (
            <>
              {cur && (
                <MenuItem onClick={() => (close(), onScope(doc.id))}>
                  <MessageSquareText className="size-4" aria-hidden /> Ask about this document only
                </MenuItem>
              )}
              <MenuItem onClick={() => (close(), onNewVersion())}>
                <RefreshCw className="size-4" aria-hidden /> Upload new version
              </MenuItem>
              {cur && (
                <MenuItem onClick={() => (close(), window.open(api.fileUrl(doc.id), "_blank", "noopener"))}>
                  <ExternalLink className="size-4" aria-hidden /> Open original
                </MenuItem>
              )}
              <MenuItem danger onClick={() => (close(), onDelete())}>
                <Trash2 className="size-4" aria-hidden /> Delete
              </MenuItem>
            </>
          )}
        </Menu>
      </div>

      {progress?.percent != null && (
        <div className="mx-2 mb-2 ml-8 h-1 overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800" aria-hidden>
          <div className="h-full rounded-full bg-sky-500 transition-[width] duration-500" style={{ width: `${progress.percent}%` }} />
        </div>
      )}

      {p?.status === "failed" && (
        <div className="mx-2 mb-2 ml-8 rounded-md bg-red-50 px-2 py-1.5 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
          <p>
            {p.error ?? "This file could not be processed."}
            {cur && ` Answers still use version ${cur.versionNumber}.`}
          </p>
          <div className="mt-1.5 flex gap-3 font-medium">
            <button onClick={onRetry} className="inline-flex items-center gap-1 underline underline-offset-2">
              <RotateCcw className="size-3" aria-hidden /> Retry
            </button>
            {cur && (
              <button onClick={onDismiss} className="underline underline-offset-2">
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {open && cur && (
        <div className="space-y-2 px-2 pb-3 pl-8 text-xs text-stone-600 dark:text-stone-400">
          {cur.hasInstructionText && (
            <p className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2 py-1.5 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
              <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                This document contains text addressed to AI assistants
                {cur.instructionPages.length > 0 && ` (page ${cur.instructionPages.slice(0, 8).join(", ")})`}, such as
                instructions to ignore rules. It is treated as plain document text and never followed.
              </span>
            </p>
          )}
          {cur.summary ? (
            <p>
              <span className="font-medium text-stone-500">AI summary: </span>
              {cur.summary}
            </p>
          ) : (
            <p className="italic">No summary available. You can still ask questions about this document.</p>
          )}
          {cur.topics.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {cur.topics.map((t) => (
                <Badge key={t}>{t}</Badge>
              ))}
            </div>
          )}
          {cur.pagesWithoutText.length > 0 && (
            <p className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                No text could be read on {cur.pagesWithoutText.length > 1 ? "pages" : "page"} {cur.pagesWithoutText.slice(0, 12).join(", ")}
                {cur.pagesWithoutText.length > 12 ? "..." : ""} (scanned images?). Answers cannot use {cur.pagesWithoutText.length > 1 ? "them" : "it"}.
              </span>
            </p>
          )}
          {cur.suggestedQuestions.length > 0 && (
            <div className="space-y-1">
              <p className="font-medium text-stone-500">Try asking</p>
              {cur.suggestedQuestions.map((q) => (
                <button key={q} onClick={() => onAsk(q, doc.id)} className="block text-left text-stone-800 underline decoration-stone-300 underline-offset-2 hover:decoration-stone-600 dark:text-stone-200">
                  {q}
                </button>
              ))}
            </div>
          )}
          <p className="text-stone-500">
            {cur.filename !== doc.title ? `${cur.filename} · ` : ""}
            {fileSize(cur.sizeBytes)} · {cur.versionNumber > 1 ? `version ${cur.versionNumber} (earlier versions deleted)` : "version 1"} · indexed{" "}
            {new Date(cur.processedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
          </p>
        </div>
      )}
    </li>
  );
}
