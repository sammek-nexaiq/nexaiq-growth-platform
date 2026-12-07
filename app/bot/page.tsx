export const metadata = { title: "NexaIQResearchBot" };

/** Contact page named in the research bot's user agent (BUILD_PACK §6). */
export default function BotPage() {
  return (
    <main className="mx-auto mt-16 max-w-xl px-6 text-sm leading-relaxed">
      <h1 className="text-xl font-semibold">NexaIQResearchBot</h1>
      <p className="mt-4">This crawler reads up to three public pages of a medical-device company (home, products, about or team) to note what the company sells. It follows robots.txt, sends one request at a time and identifies itself as <code>NexaIQResearchBot/1.0</code>.</p>
      <p className="mt-4">To keep it off your site, add to robots.txt:</p>
      <pre className="mt-2 rounded bg-zinc-100 p-3">User-agent: NexaIQResearchBot{"\n"}Disallow: /</pre>
    </main>
  );
}
