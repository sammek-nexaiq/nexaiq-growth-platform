"use client";

import { useFormStatus } from "react-dom";

/** Disabled while the form is submitting, so a double click sends one request. */
export function SubmitButton({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-60"
    >
      {pending ? "Signing in…" : children}
    </button>
  );
}
