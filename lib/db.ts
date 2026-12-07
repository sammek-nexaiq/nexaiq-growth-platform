import "server-only";
import postgres from "postgres";
import { env } from "./env";

/**
 * Direct Postgres connection (porsager `postgres`), used by the worker and by
 * server actions that need to bypass RLS after checking the user's role in code.
 * `prepare: false` keeps it compatible with Supabase's transaction pooler.
 */
let client: postgres.Sql | undefined;

export function sql(): postgres.Sql {
  if (!client) {
    client = postgres(env().DATABASE_URL, {
      prepare: false,
      max: 5,
      idle_timeout: 30,
      connect_timeout: 10,
      onnotice: () => {},
    });
  }
  return client;
}

export async function closeDb(): Promise<void> {
  if (client) {
    await client.end({ timeout: 5 });
    client = undefined;
  }
}
