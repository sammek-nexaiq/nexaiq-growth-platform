/** Dev check: fetch Tier A home pages live (no model call) and show what research would read. */
import { closeDb, sql } from "@/lib/db";
import { fetchPage } from "@/lib/connectors/web";
import { choosePages } from "@/lib/research/research";

try {
  const db = sql();
  const rows = await db<{ name: string; domain: string }[]>`
    select f.name, f.domain from firm_scores s join firms f on f.id = s.firm_id
    where s.run_id = (select max(id) from scoring_runs) and s.tier = 'A' and f.domain is not null order by s.score desc`;
  for (const r of rows) {
    try {
      const home = await fetchPage(`https://${r.domain}/`);
      const picks = choosePages(home, 3);
      console.log(`${r.domain.padEnd(28)} ${String(home.status).padEnd(4)} text=${String(home.text.length).padStart(6)} pages=${picks.map((u) => new URL(u).pathname).join(" ")}`);
    } catch (e) {
      console.log(`${r.domain.padEnd(28)} ERR  ${(e as Error).constructor.name}: ${(e as Error).message.slice(0, 80)}`);
    }
  }
} finally {
  await closeDb();
}
