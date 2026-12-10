import { Quote } from "lucide-react";

export function Logo({ small = false }: { small?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 font-semibold tracking-tight">
      <span
        className={`inline-flex items-center justify-center rounded-lg bg-stone-900 text-amber-300 dark:bg-stone-100 dark:text-amber-600 ${small ? "size-7" : "size-9"}`}
      >
        <Quote className={small ? "size-4" : "size-5"} aria-hidden />
      </span>
      <span className={small ? "text-base" : "text-xl"}>Groundwork</span>
    </span>
  );
}
