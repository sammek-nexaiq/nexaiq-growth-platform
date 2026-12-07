import { confirmLogin } from "./actions";

export default async function ConfirmPage({ searchParams }: PageProps<"/auth/confirm">) {
  const { token } = await searchParams;
  const value = typeof token === "string" ? token : "";
  return (
    <main className="mx-auto mt-24 max-w-sm px-6">
      <h1 className="text-xl font-semibold">Sign in to NexaIQ Growth</h1>
      {value ? (
        <form action={confirmLogin} className="mt-6">
          <input type="hidden" name="token" value={value} />
          <button type="submit" className="w-full rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-700">
            Continue
          </button>
        </form>
      ) : (
        <p className="mt-4 text-sm text-red-700">This link is incomplete. Request a new one from the sign-in page.</p>
      )}
    </main>
  );
}
