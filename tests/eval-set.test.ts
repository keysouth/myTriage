import { describe, expect, it } from "vitest";
import data from "../eval/messages.json";
import { TYPES, URGENCIES } from "@/lib/labels";

const msgs = data.messages;

describe("labeled test messages", () => {
  it("has 45 messages with unique ids", () => {
    expect(msgs).toHaveLength(45);
    expect(new Set(msgs.map((m) => m.id)).size).toBe(45);
  });

  it("holds back 15 and tunes on 10", () => {
    expect(msgs.filter((m) => m.set === "held_back")).toHaveLength(15);
    expect(msgs.filter((m) => m.set === "tune")).toHaveLength(10);
    expect(msgs.filter((m) => m.set === "held_back_v2")).toHaveLength(10);
    expect(msgs.filter((m) => m.set === "held_back_v3")).toHaveLength(10);
  });

  it("uses only the allowed labels", () => {
    for (const m of msgs) {
      expect(TYPES).toContain(m.type);
      expect(URGENCIES).toContain(m.urgency);
    }
  });
});
