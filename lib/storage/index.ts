import "server-only";
import type postgres from "postgres";

/**
 * Private file storage for intake uploads. Backend: Postgres (`intake_blobs`),
 * written in chunks because Vercel functions accept at most 4.5 MB per request.
 * Files are served only through a role-checked route, never by public URL.
 * A bucket (S3-compatible) can replace this behind the same functions.
 */
export const CHUNK_BYTES = 3 * 1024 * 1024;

export async function createBlob(sql: postgres.Sql, tenantId: string, intakeId: string, path: string): Promise<void> {
  await sql`insert into intake_blobs (path, tenant_id, intake_id) values (${path}, ${tenantId}, ${intakeId}) on conflict (path) do nothing`;
}

/**
 * Append a chunk at `offset`. A retried chunk that is already stored is ignored,
 * a gap is refused. Returns the new length.
 */
export async function appendChunk(sql: postgres.Sql, path: string, offset: number, chunk: Uint8Array): Promise<number> {
  return sql.begin(async (tx) => {
    const [b] = await tx<{ len: number }[]>`select octet_length(data) as len from intake_blobs where path = ${path} for update`;
    if (!b) throw new Error("unknown upload");
    if (offset + chunk.length <= b.len) return b.len; // already have it
    if (offset !== b.len) throw new Error(`chunk at ${offset} but ${b.len} bytes stored`);
    const [n] = await tx<{ len: number }[]>`update intake_blobs set data = data || ${Buffer.from(chunk)} where path = ${path} returning octet_length(data) as len`;
    return n.len;
  });
}

export async function blobLength(sql: postgres.Sql, path: string): Promise<number> {
  const [b] = await sql<{ len: number }[]>`select octet_length(data) as len from intake_blobs where path = ${path}`;
  return b?.len ?? -1;
}

export async function readBlob(sql: postgres.Sql, path: string): Promise<Buffer | null> {
  const [b] = await sql<{ data: Buffer }[]>`select data from intake_blobs where path = ${path}`;
  return b?.data ?? null;
}
