import "server-only";

/**
 * Shared fetch with timeout, retries with jitter on 429/5xx/network errors,
 * and typed failures. Connectors build on this; none of them call fetch directly.
 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly url: string,
  ) {
    super(`HTTP ${status} from ${new URL(url).host}: ${body.slice(0, 200)}`);
  }
}

export type FetchOpts = {
  timeoutMs?: number;
  retries?: number;
  /** Statuses returned to the caller instead of thrown (e.g. 404 "no matches"). */
  passStatuses?: number[];
  signal?: AbortSignal;
  baseDelayMs?: number;
} & Omit<RequestInit, "signal">;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    });
  });

export async function fetchWithRetry(url: string, opts: FetchOpts = {}): Promise<Response> {
  const { timeoutMs = 15_000, retries = 3, passStatuses = [], signal, baseDelayMs = 500, ...init } = opts;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const res = await fetch(url, { ...init, signal: combined });
      if (res.ok || passStatuses.includes(res.status)) return res;
      const body = await res.text();
      const retryable = res.status === 429 || res.status >= 500;
      lastErr = new HttpError(res.status, body, url);
      if (!retryable || attempt === retries) throw lastErr;
      const retryAfter = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : baseDelayMs * 2 ** attempt;
      await sleep(wait + Math.random() * baseDelayMs, signal);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (signal?.aborted) throw e;
      lastErr = e;
      if (attempt === retries) break;
      await sleep(baseDelayMs * 2 ** attempt + Math.random() * baseDelayMs, signal);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
