import "server-only";
import postgres from "postgres";
import { env } from "./env";

/**
 * Postgres connection (porsager `postgres`). The connecting role owns the tables
 * and bypasses RLS: use it only for system work (worker, seed) or after a role
 * check in code. Anything read on behalf of a signed-in user goes through
 * `withUser`, which runs under RLS as `app_user`.
 *
 * TLS comes from the URL (`?sslmode=require` for Railway's public proxy).
 */
let client: postgres.Sql | undefined;

export function sql(): postgres.Sql {
  if (!client) {
    client = postgres(env().DATABASE_URL, {
      prepare: false,
      max: env().DB_POOL_MAX,
      idle_timeout: 20,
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

/**
 * Run `fn` in one transaction as `app_user` with auth.uid() = userId, so every
 * row-level security policy applies. Settings are transaction-local, so a pooled
 * connection never carries one user's identity into another request.
 * Pass `null` for an anonymous read (sees nothing protected).
 */
export async function withUser<T>(db: postgres.Sql, userId: string | null, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return (await db.begin(async (tx) => {
    await tx`select set_config('app.user_id', ${userId ?? ""}, true)`;
    await tx`set local role app_user`;
    return fn(tx);
  })) as T;
}
