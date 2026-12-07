import "server-only";
import { z } from "zod";

/**
 * Server-side environment. Parsed lazily so a missing optional key only fails
 * the code path that needs it, not the whole process.
 */
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(20).default(5),
  NEXT_PUBLIC_APP_URL: z.string().url().optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM: z.string().optional(),
  ENCRYPTION_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  MODEL_FAST: z.string().default("claude-haiku-5-5"),
  MODEL_SMART: z.string().default("claude-sonnet-5-5"),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(3),
  PORT: z.coerce.number().int().default(8080),
  CONNECTOR_MODE: z.enum(["live", "fixture"]).default("live"),
  OPENFDA_API_KEY: z.string().optional(),
  VERIFIER_PROVIDER: z.enum(["reoon", "zerobounce"]).optional(),
  VERIFIER_API_KEY: z.string().optional(),
  HUNTER_API_KEY: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  OPERATOR_EMAIL: z.string().optional(),
  GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      // Only names are reported, never values.
      const keys = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
      throw new Error(`Invalid or missing environment variables: ${keys}`);
    }
    cached = parsed.data;
  }
  return cached;
}
