import { unsubscribe } from "./actions";

/**
 * Public opt-out page. GET only shows the button (mail scanners prefetch
 * links); the POST from the button suppresses the address and its domain.
 */
export default async function UnsubscribePage({ params, searchParams }: PageProps<"/u/[token]">) {
  const { token } = await params;
  const q = await searchParams;
  return (
    <main className="mx-auto mt-24 max-w-sm px-6">
      <h1 className="text-xl font-semibold">Unsubscribe</h1>
      {q.done ? (
        <p className="mt-4 text-sm text-zinc-700" data-testid="unsubscribed">
          Done. You will not receive further emails from us.
        </p>
      ) : q.unknown ? (
        <p className="mt-4 text-sm text-red-700">This link is not valid. Reply to the email with &quot;unsubscribe&quot; and we will remove you.</p>
      ) : (
        <form action={unsubscribe} className="mt-6">
          <input type="hidden" name="token" value={token} />
          <p className="mb-4 text-sm text-zinc-700">Stop all further emails from this sender to your address and company.</p>
          <button className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700">Unsubscribe</button>
        </form>
      )}
    </main>
  );
}
