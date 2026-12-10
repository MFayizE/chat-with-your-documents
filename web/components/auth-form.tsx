"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { Logo } from "./logo";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isSignup = mode === "signup";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await (isSignup ? api.signup(email, password) : api.login(email, password));
      router.replace("/");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <Logo />
          <p className="mt-3 text-sm text-stone-600 dark:text-stone-400">
            Ask questions about your documents. Every answer shows the exact words it came from.
          </p>
        </div>
        <form
          onSubmit={submit}
          className="space-y-4 rounded-xl border border-stone-200 bg-white p-6 shadow-sm dark:border-stone-800 dark:bg-stone-900"
        >
          <h1 className="text-lg font-semibold">{isSignup ? "Create your account" : "Sign in"}</h1>
          <label className="block">
            <span className="text-sm font-medium">Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-stone-300 bg-transparent px-3 py-2 text-sm outline-none focus:border-stone-500 focus:ring-2 focus:ring-stone-500/20 dark:border-stone-700"
            />
          </label>
          <label className="block">
            <span className="text-sm font-medium">Password</span>
            <input
              type="password"
              required
              minLength={8}
              autoComplete={isSignup ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-stone-300 bg-transparent px-3 py-2 text-sm outline-none focus:border-stone-500 focus:ring-2 focus:ring-stone-500/20 dark:border-stone-700"
            />
            {isSignup && <span className="mt-1 block text-xs text-stone-500">At least 8 characters.</span>}
          </label>
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-stone-900 px-3 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-60 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-stone-300"
          >
            {busy ? "Please wait..." : isSignup ? "Create account" : "Sign in"}
          </button>
          <p className="text-center text-sm text-stone-600 dark:text-stone-400">
            {isSignup ? "Already have an account? " : "New here? "}
            <Link href={isSignup ? "/login" : "/signup"} className="font-medium text-stone-900 underline dark:text-stone-100">
              {isSignup ? "Sign in" : "Create an account"}
            </Link>
          </p>
        </form>
        <p className="mt-6 flex items-start gap-2 text-xs text-stone-500">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
          Your documents are visible only to you. Deleting a document removes the file, its search index and any
          answers that quoted it.
        </p>
      </div>
    </main>
  );
}
