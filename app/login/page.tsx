import { sendMagicLink } from "./actions";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  return (
    <main className="mx-auto mt-24 max-w-sm px-6">
      <h1 className="text-xl font-semibold">NexaIQ Growth</h1>
      <p className="mt-1 text-sm text-zinc-600">Sign in with a link sent to your work email.</p>

      {sp.sent ? (
        <p className="mt-6 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          If that address has access, a sign-in link is on its way. Check your inbox.
        </p>
      ) : (
        <form action={sendMagicLink} className="mt-6 space-y-3">
          <label htmlFor="email" className="block text-sm font-medium">Email</label>
          <input id="email" name="email" type="email" required autoComplete="email"
            className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-900" />
          <button type="submit" className="w-full rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-700">
            Send sign-in link
          </button>
          {sp.error ? (
            <p className="text-sm text-red-700">
              {sp.error === "invalid" ? "Enter a valid email address." : sp.error === "link" ? "That link has expired or was already used. Request a new one." : "Could not send the link. Try again."}
            </p>
          ) : null}
        </form>
      )}
    </main>
  );
}
