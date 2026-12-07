import Link from "next/link";
import { signOut } from "@/app/login/actions";
import { requireUser } from "@/app/_lib/session";

export default async function AppLayout({ children }: LayoutProps<"/app">) {
  const user = await requireUser();
  const roles = [...new Set(user.memberships.map((m) => m.role))].join(", ") || "no role";
  return (
    <div className="min-h-full">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-3">
          <Link href="/app" className="font-semibold">NexaIQ Growth</Link>
          <div className="flex items-center gap-4 text-sm text-zinc-600">
            <span data-testid="whoami">{user.email} · {roles}</span>
            <form action={signOut}>
              <button className="rounded-md border border-zinc-300 px-2 py-1 hover:bg-zinc-100">Sign out</button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-6 py-8">{children}</main>
    </div>
  );
}
