import { describe, expect, it } from "vitest";
import { SCHEDULES, idempotencyKey, isoWeek, periodLabel } from "@/lib/jobs/schedule";

const byType = (t: string) => SCHEDULES.find((s) => s.type === t)!;

describe("schedule keys", () => {
  it("ISO week", () => {
    expect(isoWeek(2026, 12, 8)).toBe("2026-W50");
    expect(isoWeek(2027, 1, 1)).toBe("2026-W53");
    expect(isoWeek(2026, 1, 1)).toBe("2026-W01");
  });

  it("keys are evaluated in IST, not UTC", () => {
    // 2026-12-07 20:30 UTC = 2026-12-08 02:00 IST (Tuesday)
    const at = new Date("2026-12-07T20:30:00Z");
    expect(periodLabel("day", at)).toBe("2026-12-08");
    expect(idempotencyKey(byType("discovery"), "meditec", at)).toBe("discovery:meditec:2026-W50");
  });

  it("a double fire in the same slot gives the same key", () => {
    const a = new Date("2026-12-07T10:15:00Z");
    const b = new Date("2026-12-07T10:15:00.900Z");
    const s = byType("heartbeat");
    expect(idempotencyKey(s, null, a)).toBe(idempotencyKey(s, null, b));
    expect(idempotencyKey(s, null, a)).toBe("heartbeat:global:2026-12-07T15:45");
  });

  it("covers every job in the build pack schedule", () => {
    expect(SCHEDULES.map((s) => s.type).sort()).toEqual(
      ["digest", "discovery", "followups", "gmail-poll", "heartbeat", "lessons", "radar", "sheet-mirror"],
    );
  });
});
