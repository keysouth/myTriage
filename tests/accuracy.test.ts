import { describe, expect, it } from "vitest";
import { canShip, score, type ExpectedLabel, type PredictedLabel } from "@/lib/accuracy";

const held = (id: string, type: ExpectedLabel["type"], urgency: ExpectedLabel["urgency"]): ExpectedLabel =>
  ({ id, set: "held_back", type, urgency });

// 10 held-back messages: 2 urgent, 8 non-urgent.
const expected: ExpectedLabel[] = [
  held("A", "Repair", "Urgent"), held("B", "Repair", "Urgent"),
  ...["C", "D", "E", "F", "G", "H", "I", "J"].map((id) => held(id, "Quote", "Non-urgent")),
  { id: "T", set: "tune", type: "Other", urgency: "Non-urgent" },
];
const perfect: PredictedLabel[] = expected.map(({ id, type, urgency }) => ({ id, type, urgency }));
const change = (id: string, p: Partial<PredictedLabel>) =>
  perfect.map((x) => (x.id === id ? { ...x, ...p } : x));

describe("score", () => {
  it("passes a perfect run and counts only the chosen set", () => {
    const s = score(expected, perfect);
    expect(s).toMatchObject({ count: 10, passed: true, typeAccuracy: 1, falseAlarmRate: 0 });
  });

  it("fails on a single missed urgent message", () => {
    const s = score(expected, change("A", { urgency: "Non-urgent" }));
    expect(s.missedUrgent).toEqual(["A"]);
    expect(s.passed).toBe(false);
  });

  it("counts a message with no result as missed and wrong", () => {
    const s = score(expected, perfect.filter((p) => p.id !== "B"));
    expect(s.missedUrgent).toEqual(["B"]);
    expect(s.wrongType).toEqual([{ id: "B", expected: "Repair", got: null }]);
  });

  it("allows at most 1 false alarm", () => {
    const one = score(expected, change("C", { urgency: "Urgent" }));
    expect(one.falseAlarms).toEqual(["C"]);
    expect(one.passed).toBe(true);
    const two = change("C", { urgency: "Urgent" }).map((x) => (x.id === "D" ? { ...x, urgency: "Urgent" as const } : x));
    const s = score(expected, two);
    expect(s.falseAlarms).toEqual(["C", "D"]);
    expect(s.passed).toBe(false);
  });

  it("needs at least 90% of types right", () => {
    expect(score(expected, change("C", { type: "Billing" })).typeAccuracy).toBe(0.9);
    expect(score(expected, change("C", { type: "Billing" })).passed).toBe(true);
    const two = change("C", { type: "Billing" }).map((x) => (x.id === "D" ? { ...x, type: "Other" as const } : x));
    expect(score(expected, two).passed).toBe(false);
  });
});

describe("canShip", () => {
  it("blocks a change that lowers type accuracy or misses an urgent message", () => {
    const before = score(expected, perfect);
    expect(canShip(before, score(expected, change("C", { type: "Billing" }))).ships).toBe(false);
    expect(canShip(null, score(expected, change("A", { urgency: "Non-urgent" }))).ships).toBe(false);
    expect(canShip(before, before).ships).toBe(true);
  });
});
