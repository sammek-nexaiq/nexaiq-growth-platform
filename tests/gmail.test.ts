/** Gmail MIME, reply parsing, and rule 2: nothing in lib/ or app/ can send email through Gmail. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addressOf, buildMime, parseMime, stripQuoted } from "@/lib/connectors/gmail";
import { UNSUBSCRIBE_RE } from "@/lib/outreach/suppress";

describe("gmail mime", () => {
  it("builds a plain-text draft with List-Unsubscribe and one-click headers", () => {
    const raw = buildMime({
      from: "Asha Rao <out@meditec.example>",
      to: "Jane Doe <jane@acme.test>",
      subject: "Spéculum second source",
      body: "Hi Jane,\nLine two.\n--\nAsha",
      inReplyTo: "<abc@mail>",
      references: "<abc@mail>",
      listUnsubscribeUrl: "https://app.example/u/tok/one-click",
      listUnsubscribeMailto: "out@meditec.example",
    });
    expect(raw).not.toMatch(/[+/=]/); // base64url
    const m = parseMime(raw);
    expect(m.headers["list-unsubscribe"]).toBe("<https://app.example/u/tok/one-click>, <mailto:out@meditec.example?subject=unsubscribe>");
    expect(m.headers["list-unsubscribe-post"]).toBe("List-Unsubscribe=One-Click");
    expect(m.headers["in-reply-to"]).toBe("<abc@mail>");
    expect(m.headers.subject).toMatch(/^=\?UTF-8\?B\?/);
    expect(m.text).toBe("Hi Jane,\nLine two.\n--\nAsha");
  });

  it("strips quoted history from replies", () => {
    expect(stripQuoted("Yes please send samples.\n\nOn Tue, 8 Dec 2026 at 10:00, Asha <a@b.c> wrote:\n> Hi Jane")).toBe("Yes please send samples.");
    expect(stripQuoted("Sure.\n> quoted\nThanks")).toBe("Sure.\nThanks");
    expect(addressOf("Jane Doe <Jane@Acme.test>")).toBe("jane@acme.test");
  });

  it("catches plain opt-out wording in code", () => {
    for (const t of ["Please remove me from your list", "unsubscribe", "Do not contact me again", "stop emailing me", "Please opt-out"]) expect(UNSUBSCRIBE_RE.test(t)).toBe(true);
    for (const t of ["Can you send samples?", "Not right now, try in March", "We stopped buying from China"]) expect(UNSUBSCRIBE_RE.test(t)).toBe(false);
  });
});

describe("rule 2: the AI never sends an email", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
    });
  it("no Gmail send endpoint appears in lib/, app/ or worker/", () => {
    const hits = ["lib", "app", "worker"].flatMap(files).filter((f) => /messages\/send|drafts\/send|messages\.send|drafts\.send/.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
});
