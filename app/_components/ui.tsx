import Link from "next/link";
import type { ReactNode } from "react";

/** Small shared building blocks so screens stay consistent without a UI kit. */
export function PageTitle({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="text-lg font-semibold">{children}</h1>
      {sub && <p className="mt-1 text-sm text-zinc-600">{sub}</p>}
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-zinc-200 bg-white p-5 ${className}`}>{children}</div>;
}

export function Badge({ children, tone = "zinc" }: { children: ReactNode; tone?: "zinc" | "green" | "amber" | "red" | "blue" }) {
  const tones = {
    zinc: "bg-zinc-100 text-zinc-700",
    green: "bg-emerald-50 text-emerald-800",
    amber: "bg-amber-50 text-amber-800",
    red: "bg-red-50 text-red-800",
    blue: "bg-sky-50 text-sky-800",
  };
  return <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-zinc-300 p-6 text-sm text-zinc-500">{children}</p>;
}

export function Button({ children, tone = "dark", name, value }: { children: ReactNode; tone?: "dark" | "light" | "red"; name?: string; value?: string }) {
  const tones = {
    dark: "bg-zinc-900 text-white hover:bg-zinc-700",
    light: "border border-zinc-300 bg-white hover:bg-zinc-100",
    red: "border border-red-300 bg-white text-red-700 hover:bg-red-50",
  };
  return (
    <button name={name} value={value} className={`rounded-md px-3 py-1.5 text-sm font-medium ${tones[tone]}`}>
      {children}
    </button>
  );
}

export function NavLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="rounded px-2 py-1 text-sm text-zinc-700 hover:bg-zinc-100">
      {children}
    </Link>
  );
}

export const fmtDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "—";
export const fmtDateTime = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "short" }) : "—";
