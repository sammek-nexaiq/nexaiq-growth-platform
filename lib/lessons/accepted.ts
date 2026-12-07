import "server-only";
import type postgres from "postgres";

/** Accepted tone/content lessons, newest first: what the outreach writer is told. */
export async function acceptedLessons(sql: postgres.Sql, tenantId: string, limit = 10): Promise<string[]> {
  const rows = await sql<{ text: string }[]>`
    select text from lessons where tenant_id = ${tenantId} and status = 'accepted' and kind in ('tone','content')
    order by decided_at desc nulls last limit ${limit}`;
  return rows.map((r) => r.text);
}
