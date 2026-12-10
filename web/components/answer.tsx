"use client";

import { Fragment, useState } from "react";
import { BadgeCheck, Check, ChevronDown, CircleSlash, Copy, EyeOff, Info } from "lucide-react";
import { pages, type Citation, type Message, type Statement } from "@/lib/api";
import { Badge } from "./ui";

/**
 * Renders an assistant message. Answers are plain React text (never HTML or markdown), so a
 * document cannot inject links, images or scripts into the page through an answer.
 */
export function AssistantMessage({ message, onCite }: { message: Message; onCite: (c: Citation) => void }) {
  if (message.outcome === "redacted") {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-dashed border-stone-300 px-4 py-3 text-sm italic text-stone-500 dark:border-stone-700">
        <EyeOff className="mt-0.5 size-4 shrink-0" aria-hidden />
        This answer was removed because a document it used was deleted.
      </div>
    );
  }

  if (message.outcome === "not_found") {
    const closest = message.citations.filter((c) => c.kind === "closest");
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm dark:border-amber-900/60 dark:bg-amber-950/30">
        <p className="flex items-center gap-2 font-medium text-amber-900 dark:text-amber-200">
          <CircleSlash className="size-4" aria-hidden />
          Not found in your documents
        </p>
        <p className="mt-1 text-amber-900/80 dark:text-amber-200/80">
          {message.answer?.withheld
            ? "A draft answer could not be matched word for word to your documents, so it is not shown. Try asking more specifically."
            : closest.length
              ? "Your documents do not appear to answer this. Rather than guess, here are the passages that came closest."
              : "There is nothing in your documents to answer from yet. Upload a document, or wait until it finishes indexing."}
        </p>
        {closest.length > 0 && <ClosestPassages citations={closest} onCite={onCite} />}
      </div>
    );
  }

  const a = message.answer;
  if (!a) return <p className="text-sm text-stone-500">{message.content}</p>;
  const cites = message.citations.filter((c) => c.kind === "cite");
  const byMarker = new Map(cites.map((c) => [c.marker, c]));

  return (
    <div className="space-y-3">
      <div className="space-y-2 text-[15px] leading-relaxed">
        {groupStatements(a.statements).map((group, i) =>
          group[0]!.format === "bullet" ? (
            <ul key={i} className="list-disc space-y-1 pl-5">
              {group.map((s, j) => (
                <li key={j}>
                  <StatementText s={s} byMarker={byMarker} onCite={onCite} />
                </li>
              ))}
            </ul>
          ) : (
            <p key={i}>
              {group.map((s, j) => (
                <Fragment key={j}>
                  {j > 0 && " "}
                  <StatementText s={s} byMarker={byMarker} onCite={onCite} />
                </Fragment>
              ))}
            </p>
          ),
        )}
      </div>

      {(a.missing || a.removedCount > 0) && (
        <div className="space-y-1 text-xs text-stone-500">
          {a.missing && (
            <p className="flex items-start gap-1.5">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              Not covered by your documents: {a.missing}
            </p>
          )}
          {a.removedCount > 0 && (
            <p className="flex items-start gap-1.5">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {a.removedCount} statement{a.removedCount > 1 ? "s were" : " was"} left out because {a.removedCount > 1 ? "they" : "it"} could not be verified against your documents.
            </p>
          )}
        </div>
      )}

      <div className="rounded-xl border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
        <p className="flex items-center gap-1.5 border-b border-stone-100 px-3 py-2 text-xs font-medium text-stone-500 dark:border-stone-800">
          <BadgeCheck className="size-3.5 text-emerald-600" aria-hidden />
          Sources: every quote below was found word for word in your documents
        </p>
        <ol className="divide-y divide-stone-100 dark:divide-stone-800">
          {cites.map((c) => (
            <li key={c.id}>
              <button onClick={() => onCite(c)} className="flex w-full gap-3 px-3 py-2 text-left hover:bg-stone-50 dark:hover:bg-stone-800/50">
                <Marker n={c.marker} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-stone-500">
                    <span className="truncate font-medium text-stone-700 dark:text-stone-300">{c.documentTitle}</span>
                    <span>v{c.versionNumber}</span>
                    {pages(c.pageStart, c.pageEnd) && <span>{pages(c.pageStart, c.pageEnd)}</span>}
                    {!c.isCurrentVersion && <Badge tone="amber">older version</Badge>}
                  </span>
                  <span className="mt-0.5 line-clamp-2 block text-sm text-stone-700 dark:text-stone-300">&ldquo;{c.quote}&rdquo;</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      </div>
      <CopyAnswer message={message} />
    </div>
  );
}

/** Copies the answer with its sources, so it can be pasted into an email or a note. */
function CopyAnswer({ message }: { message: Message }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const cites = message.citations.filter((c) => c.kind === "cite");
    const text = [
      ...(message.answer?.statements ?? []).map((s) => `${s.format === "bullet" ? "- " : ""}${s.text} ${s.markers.map((m) => `[${m}]`).join("")}`.trim()),
      "",
      "Sources:",
      ...cites.map((c) => `[${c.marker}] ${c.documentTitle}, version ${c.versionNumber}${pages(c.pageStart, c.pageEnd) ? `, ${pages(c.pageStart, c.pageEnd)}` : ""}: "${c.quote}"`),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be blocked; nothing else to do.
    }
  };
  return (
    <div className="flex items-center gap-3 text-xs text-stone-500">
      <button onClick={() => void copy()} className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-stone-100 hover:text-stone-800 dark:hover:bg-stone-800 dark:hover:text-stone-200">
        {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
        {copied ? "Copied" : "Copy answer with sources"}
      </button>
      <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
    </div>
  );
}

function StatementText({ s, byMarker, onCite }: { s: Statement; byMarker: Map<number, Citation>; onCite: (c: Citation) => void }) {
  return (
    <>
      {s.text}
      {s.markers.map((m) => {
        const c = byMarker.get(m);
        return c ? (
          <button key={m} onClick={() => onCite(c)} className="ml-0.5 align-super" aria-label={`Source ${m}: ${c.documentTitle}`}>
            <Marker n={m} small />
          </button>
        ) : null;
      })}
    </>
  );
}

function Marker({ n, small = false }: { n: number; small?: boolean }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded bg-amber-100 font-mono font-semibold text-amber-900 hover:bg-amber-200 dark:bg-amber-900/50 dark:text-amber-200 ${small ? "h-4 min-w-4 px-0.5 text-[10px]" : "h-5 min-w-5 px-1 text-xs"}`}
    >
      {n}
    </span>
  );
}

function ClosestPassages({ citations, onCite }: { citations: Citation[]; onCite: (c: Citation) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1 text-xs font-medium text-amber-900 dark:text-amber-200" aria-expanded={open}>
        <ChevronDown className={`size-3.5 transition ${open ? "rotate-180" : ""}`} aria-hidden />
        Closest passages (not a confirmed answer)
      </button>
      {open && (
        <ul className="mt-2 space-y-2">
          {citations.map((c) => (
            <li key={c.id}>
              <button onClick={() => onCite(c)} className="w-full rounded-lg bg-white/70 px-3 py-2 text-left text-xs hover:bg-white dark:bg-stone-900/60 dark:hover:bg-stone-900">
                <span className="font-medium">
                  {c.documentTitle} {pages(c.pageStart, c.pageEnd) && `· ${pages(c.pageStart, c.pageEnd)}`}
                </span>
                <span className="mt-1 line-clamp-3 block text-stone-600 dark:text-stone-400">{c.quote}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function groupStatements(statements: Statement[]): Statement[][] {
  const groups: Statement[][] = [];
  for (const s of statements) {
    const last = groups[groups.length - 1];
    if (last && last[0]!.format === s.format) last.push(s);
    else groups.push([s]);
  }
  return groups;
}
