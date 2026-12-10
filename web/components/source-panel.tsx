"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, Loader2, X } from "lucide-react";
import { api, ApiError, pages, type Citation, type CitationDetail } from "@/lib/api";
import { Badge } from "./ui";

/** Shows where a citation came from: the passage around the quote, with the quote highlighted. */
export function SourcePanel({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const [detail, setDetail] = useState<{ id: string; data: CitationDetail | null; error: string | null } | null>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    api
      .citation(citation.id)
      .then((r) => live && setDetail({ id: citation.id, data: r.citation, error: null }))
      .catch((e) => live && setDetail({ id: citation.id, data: null, error: e instanceof ApiError ? e.message : "Could not load the source." }));
    return () => {
      live = false;
    };
  }, [citation.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const d = detail?.id === citation.id ? detail.data : null;

  // Bring the highlighted words into view; in a long table they can be far down the passage.
  useEffect(() => {
    if (d) body.current?.querySelector("mark")?.scrollIntoView({ block: "center" });
  }, [d]);
  const loading = detail?.id !== citation.id;
  const where = pages(citation.pageStart, citation.pageEnd);

  return (
    <aside aria-label="Source" className="flex h-full flex-col bg-white dark:bg-stone-900">
      <header className="flex items-start gap-2 border-b border-stone-200 px-4 py-3 dark:border-stone-800">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-stone-500">{citation.kind === "cite" ? `Source ${citation.marker}` : "Closest passage"}</p>
          <h2 className="truncate font-medium" title={citation.documentTitle}>
            {citation.documentTitle}
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-stone-500">
            <span>Version {citation.versionNumber}</span>
            {where && <span>{where}</span>}
            {d?.section && <span className="truncate">§ {d.section}</span>}
          </p>
        </div>
        <button onClick={onClose} aria-label="Close source" className="rounded p-1 text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800">
          <X className="size-4" aria-hidden />
        </button>
      </header>

      <div ref={body} className="scrollbar-thin flex-1 space-y-4 overflow-y-auto px-4 py-4 text-sm">
        {!citation.isCurrentVersion && (
          <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            This answer came from version {citation.versionNumber}, which has since been replaced. Ask again to get an answer from the current version.
          </p>
        )}

        {citation.kind === "cite" && (
          <div>
            <p className="mb-1 text-xs font-medium text-stone-500">Quoted</p>
            <blockquote className="border-l-2 border-amber-400 pl-3 text-stone-800 dark:text-stone-200">{citation.quote}</blockquote>
          </div>
        )}

        <div>
          <p className="mb-1 text-xs font-medium text-stone-500">In context</p>
          {loading ? (
            <p className="flex items-center gap-2 text-stone-500">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Loading
            </p>
          ) : d?.context ? (
            <div className="whitespace-pre-wrap rounded-lg bg-stone-50 p-3 font-mono text-[12.5px] leading-relaxed text-stone-700 dark:bg-stone-950 dark:text-stone-300">
              <Highlighted text={d.context} quote={citation.kind === "cite" ? citation.quote : ""} />
            </div>
          ) : (
            <p className="text-stone-500">
              {detail?.error ?? "The surrounding passage is no longer stored because this version of the document was replaced."}
            </p>
          )}
        </div>
      </div>

      {citation.isCurrentVersion && (
        <footer className="border-t border-stone-200 px-4 py-3 dark:border-stone-800">
          <a
            href={api.fileUrl(citation.documentId, citation.pageStart)}
            target="_blank"
            rel="noopener"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-stone-900 underline underline-offset-2 dark:text-stone-100"
          >
            <ExternalLink className="size-4" aria-hidden />
            Open the original{citation.pageStart ? ` at page ${citation.pageStart}` : ""}
          </a>
          {d?.mimeType && d.mimeType !== "application/pdf" && <Badge>opens as a download or plain text</Badge>}
        </footer>
      )}
    </aside>
  );
}

/** Highlight the quote inside the passage, tolerant of case, punctuation and line breaks. */
function Highlighted({ text, quote }: { text: string; quote: string }) {
  const segments = quote
    .split(/\.{3,}|…/)
    .map((s) => s.match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((t) => t.length > 0);
  const ranges: [number, number][] = [];
  let from = 0;
  for (const seg of segments) {
    const re = new RegExp(seg.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{L}\\p{N}]+"), "giu");
    re.lastIndex = from;
    const m = re.exec(text);
    if (!m) break;
    ranges.push([m.index, m.index + m[0].length]);
    from = m.index + m[0].length;
  }
  if (!ranges.length) return <>{text}</>;
  const out: React.ReactNode[] = [];
  let pos = 0;
  ranges.forEach(([s, e], i) => {
    out.push(text.slice(pos, s), <mark key={i} className="quote">{text.slice(s, e)}</mark>);
    pos = e;
  });
  out.push(text.slice(pos));
  return <>{out}</>;
}
