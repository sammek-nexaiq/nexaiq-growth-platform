import "server-only";
import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { env } from "../env";
import { fetchWithRetry } from "./http";

/**
 * Company web pages for research (BUILD_PACK §6): robots.txt respected, a
 * named user agent with a contact URL, 10 s timeout, HTML reduced to text.
 * Fixture mode reads tests/fixtures/web/<host><path>.html (path "/" → index).
 * Page text is untrusted: callers pass it to models only inside wrapUntrusted.
 */
export const MAX_TEXT = 30_000;

export function userAgent(): string {
  const base = env().NEXT_PUBLIC_APP_URL ?? "https://nexaiq-growth.vercel.app";
  return `NexaIQResearchBot/1.0 (+${base.replace(/\/$/, "")}/bot)`;
}

export type Page = { url: string; status: number; html: string; text: string; links: { href: string; label: string }[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", copy: "©", reg: "®", trade: "™" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Visible text: drops script/style/nav chrome, keeps block breaks, collapses spaces. */
export function htmlToText(html: string): string {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/header|\/footer)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(body)
    .split("\n")
    .map((l) => l.replace(/[ \t\f\v ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, MAX_TEXT);
}

export function extractLinks(html: string, base: string): { href: string; label: string }[] {
  const out: { href: string; label: string }[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const u = new URL(decodeEntities(m[1]), base);
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      out.push({ href: u.toString(), label: htmlToText(m[2]).slice(0, 80) });
    } catch {
      /* bad href */
    }
  }
  return out;
}

// ───────────── robots.txt ─────────────
type Rules = { allow: string[]; disallow: string[] };
const robotsCache = new Map<string, Rules>();

/** Rules that apply to us: our own group if present, else `*`. */
export function parseRobots(txt: string, agent = "nexaiqresearchbot"): Rules {
  const groups: { agents: string[]; rules: Rules }[] = [];
  let cur: { agents: string[]; rules: Rules } | null = null;
  let lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [key, val] = [m[1].toLowerCase(), m[2].trim()];
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) groups.push((cur = { agents: [], rules: { allow: [], disallow: [] } }));
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (!cur) continue;
      if (key === "disallow" && val) cur.rules.disallow.push(val);
      if (key === "allow" && val) cur.rules.allow.push(val);
    }
  }
  const mine = groups.find((g) => g.agents.some((a) => a !== "*" && agent.includes(a)));
  return (mine ?? groups.find((g) => g.agents.includes("*")))?.rules ?? { allow: [], disallow: [] };
}

/** Longest matching rule wins; Allow wins ties. `*` and `$` supported. */
export function robotsAllows(rules: Rules, path: string): boolean {
  const match = (pat: string) => {
    const re = new RegExp("^" + pat.replace(/[.+?^${}()|[\]\\]/g, (c) => (c === "$" ? "$" : "\\" + c)).replace(/\*/g, ".*"));
    return re.test(path);
  };
  const best = (xs: string[]) => xs.filter(match).reduce((n, p) => Math.max(n, p.length), -1);
  const a = best(rules.allow);
  const d = best(rules.disallow);
  return d < 0 || a >= d;
}

async function rulesFor(origin: string, signal?: AbortSignal): Promise<Rules> {
  const cached = robotsCache.get(origin);
  if (cached) return cached;
  let rules: Rules = { allow: [], disallow: [] };
  try {
    const res = await fetchWithRetry(`${origin}/robots.txt`, { timeoutMs: 10_000, retries: 1, passStatuses: [401, 403, 404, 410], signal, headers: { "user-agent": userAgent() } });
    if (res.status === 401 || res.status === 403) rules = { allow: [], disallow: ["/"] };
    else if (res.ok) rules = parseRobots(await res.text());
  } catch {
    /* unreachable robots.txt: treat as no rules, the page fetch will fail on its own if the host is down */
  }
  robotsCache.set(origin, rules);
  return rules;
}

function fixturePage(url: string): Page {
  const u = new URL(url);
  const path = u.pathname === "/" ? "/index" : u.pathname.replace(/\/$/, "");
  try {
    const html = readFileSync(join(process.cwd(), "tests", "fixtures", "web", u.host, `${path}.html`), "utf8");
    return { url, status: 200, html, text: htmlToText(html), links: extractLinks(html, url) };
  } catch {
    return { url, status: 404, html: "", text: "", links: [] };
  }
}

export class RobotsBlocked extends Error {}
export class BlockedHost extends Error {}

/** Private, loopback, link-local and metadata ranges: never fetched (domains come from outside data). */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
    return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
  }
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

async function assertPublicHost(host: string): Promise<void> {
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw new BlockedHost(host);
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new BlockedHost(`${host} resolves to a private address`);
}

export async function fetchPage(url: string, signal?: AbortSignal): Promise<Page> {
  if (env().CONNECTOR_MODE === "fixture") return fixturePage(url);
  let current = new URL(url);
  // Redirects are followed by hand (max 3) so every hop's host is checked before it is requested.
  for (let hop = 0; hop <= 3; hop++) {
    if (current.protocol !== "https:" && current.protocol !== "http:") throw new BlockedHost(current.protocol);
    await assertPublicHost(current.hostname);
    if (!robotsAllows(await rulesFor(current.origin, signal), current.pathname + current.search)) {
      throw new RobotsBlocked(`robots.txt disallows ${current.pathname}`);
    }
    const res = await fetchWithRetry(current.toString(), {
      timeoutMs: 10_000,
      retries: 1,
      passStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 410],
      signal,
      redirect: "manual",
      headers: { "user-agent": userAgent(), accept: "text/html,application/xhtml+xml" },
    });
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current);
      continue;
    }
    const type = res.headers.get("content-type") ?? "";
    const final = current.toString();
    if (!res.ok || !type.includes("html")) return { url: final, status: res.status, html: "", text: "", links: [] };
    const html = (await res.text()).slice(0, 2_000_000);
    return { url: final, status: res.status, html, text: htmlToText(html), links: extractLinks(html, final) };
  }
  throw new Error("too many redirects");
}
