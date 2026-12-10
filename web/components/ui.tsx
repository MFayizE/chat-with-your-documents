"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Small dropdown menu that closes on outside click or Escape. */
export function Menu({ trigger, children, align = "right" }: { trigger: (open: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      {trigger(() => setOpen((o) => !o))}
      {open && (
        <div
          role="menu"
          className={`absolute z-30 mt-1 min-w-52 overflow-hidden rounded-lg border border-stone-200 bg-white py-1 text-sm shadow-lg dark:border-stone-700 dark:bg-stone-900 ${align === "right" ? "right-0" : "left-0"}`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ onClick, children, danger = false }: { onClick: () => void; children: ReactNode; danger?: boolean }) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-stone-100 dark:hover:bg-stone-800 ${danger ? "text-red-600 dark:text-red-400" : ""}`}
    >
      {children}
    </button>
  );
}

type Choice<T> = { label: string; value: T; tone?: "primary" | "danger" | "plain" };
type ChoiceRequest<T> = { title: string; body: ReactNode; choices: Choice<T>[]; input?: { label: string; type: string } };

/**
 * Promise-based modal: `const value = await choose({...})`. Resolves to null on cancel.
 * With `input`, resolves to { value, text }.
 */
export function useChoice() {
  const [req, setReq] = useState<ChoiceRequest<string> | null>(null);
  const [text, setText] = useState("");
  const resolver = useRef<((v: { value: string; text: string } | null) => void) | null>(null);

  const choose = useCallback(<T extends string>(r: ChoiceRequest<T>) => {
    setText("");
    setReq(r as ChoiceRequest<string>);
    return new Promise<{ value: T; text: string } | null>((resolve) => {
      resolver.current = resolve as (v: { value: string; text: string } | null) => void;
    });
  }, []);

  const finish = (v: string | null) => {
    resolver.current?.(v === null ? null : { value: v, text });
    resolver.current = null;
    setReq(null);
  };

  const element = req ? createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={() => finish(null)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="choice-title"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && finish(null)}
        className="w-full max-w-md rounded-xl border border-stone-200 bg-white p-5 shadow-xl dark:border-stone-700 dark:bg-stone-900"
      >
        <h2 id="choice-title" className="text-base font-semibold">
          {req.title}
        </h2>
        <div className="mt-2 text-sm text-stone-600 dark:text-stone-300">{req.body}</div>
        {req.input && (
          <label className="mt-4 block text-sm">
            <span className="font-medium">{req.input.label}</span>
            <input
              autoFocus
              type={req.input.type}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="mt-1 w-full rounded-lg border border-stone-300 bg-transparent px-3 py-2 outline-none focus:ring-2 focus:ring-stone-500/20 dark:border-stone-700"
            />
          </label>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button onClick={() => finish(null)} className="rounded-lg px-3 py-2 text-sm hover:bg-stone-100 dark:hover:bg-stone-800">
            Cancel
          </button>
          {req.choices.map((c) => (
            <button
              key={c.value}
              autoFocus={!req.input && c === req.choices[req.choices.length - 1]}
              onClick={() => finish(c.value)}
              className={`rounded-lg px-3 py-2 text-sm font-medium ${
                c.tone === "danger"
                  ? "bg-red-600 text-white hover:bg-red-700"
                  : c.tone === "primary"
                    ? "bg-stone-900 text-white hover:bg-stone-700 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-stone-300"
                    : "border border-stone-300 hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  ) : null;

  return { choose, element };
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "amber" | "red" | "green" | "blue" }) {
  const tones = {
    neutral: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
    amber: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
    red: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
    green: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
    blue: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300",
  };
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${tones[tone]}`}>{children}</span>;
}
