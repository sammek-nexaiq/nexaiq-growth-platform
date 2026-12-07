import "server-only";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { addressOf, parseMime, type GmailClient, type GmailMessage, type HistoryResult } from "./gmail";

/**
 * Scriptable Gmail for CONNECTOR_MODE=fixture and tests. Holds drafts and
 * messages in memory (optionally persisted to a JSON file so local worker runs
 * keep state across jobs). Test helpers stand in for the person in Gmail:
 * `send` a draft (with optional edits) and `receive` a reply in a thread.
 */
type State = {
  address: string;
  historyId: number;
  drafts: Record<string, { messageId: string; threadId: string; raw: string }>;
  messages: (GmailMessage & { addedAt: number })[];
};

const id = () => randomBytes(8).toString("hex");

export class FakeGmail implements GmailClient {
  private s: State;

  constructor(
    address: string,
    private file?: string,
  ) {
    this.s = file && existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as State) : { address, historyId: 1000, drafts: {}, messages: [] };
  }

  private save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.s, null, 1));
  }

  private add(m: Omit<GmailMessage, "historyId" | "internalDate">): GmailMessage {
    this.s.historyId++;
    const msg = { ...m, historyId: String(this.s.historyId), internalDate: Date.now(), addedAt: this.s.historyId };
    this.s.messages.push(msg);
    return msg;
  }

  async profile() {
    return { emailAddress: this.s.address, historyId: String(this.s.historyId) };
  }

  async createDraft(raw: string, threadId?: string | null) {
    const draftId = `r-${id()}`;
    const messageId = id();
    const thread = threadId ?? id();
    this.s.drafts[draftId] = { messageId, threadId: thread, raw };
    this.save();
    return { draftId, messageId, threadId: thread };
  }

  async getDraft(draftId: string) {
    const d = this.s.drafts[draftId];
    return d ? { messageId: d.messageId } : null;
  }

  async deleteDraft(draftId: string) {
    delete this.s.drafts[draftId];
    this.save();
  }

  async getThread(threadId: string) {
    return this.s.messages.filter((m) => m.threadId === threadId);
  }

  async getMessage(mid: string) {
    return this.s.messages.find((m) => m.id === mid) ?? null;
  }

  async history(startHistoryId: string): Promise<HistoryResult> {
    const start = Number(startHistoryId);
    if (start < 1000) return { expired: true };
    const messages = this.s.messages.filter((m) => m.addedAt > start).map((m) => ({ id: m.id, threadId: m.threadId }));
    return { messages, historyId: String(this.s.historyId) };
  }

  // ───── helpers that play the person in Gmail ─────

  /** The draft as created (headers + text). */
  draft(draftId: string) {
    const d = this.s.drafts[draftId];
    return d ? { ...d, ...parseMime(d.raw) } : null;
  }

  draftIds(): string[] {
    return Object.keys(this.s.drafts);
  }

  /** Send a draft from Gmail: the draft goes away, a new SENT message appears in the thread. */
  send(draftId: string, edit?: { subject?: string; text?: string }): GmailMessage {
    const d = this.draft(draftId);
    if (!d) throw new Error(`no draft ${draftId}`);
    delete this.s.drafts[draftId];
    const msg = this.add({
      id: id(),
      threadId: d.threadId,
      labelIds: ["SENT"],
      from: d.headers.from ?? this.s.address,
      to: d.headers.to ?? "",
      subject: edit?.subject ?? d.headers.subject ?? "",
      messageIdHeader: `<${id()}@mail.gmail.com>`,
      text: edit?.text ?? d.text,
    });
    this.save();
    return msg;
  }

  /** A message arrives in a thread (a reply, bounce or auto-reply). */
  receive(threadId: string, from: string, text: string, subject = "Re:"): GmailMessage {
    const msg = this.add({ id: id(), threadId, labelIds: ["INBOX", "UNREAD"], from, to: this.s.address, subject, messageIdHeader: `<${id()}@example.test>`, text });
    this.save();
    return msg;
  }

  sentTo(address: string): GmailMessage[] {
    return this.s.messages.filter((m) => m.labelIds.includes("SENT") && addressOf(m.to) === address.toLowerCase());
  }
}
