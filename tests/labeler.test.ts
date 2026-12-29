import { describe, expect, it } from "vitest";
import type { LabelProvider } from "@/lib/ai/provider";
import { labelMessage } from "@/lib/labeler";
import { safetyCheck } from "@/lib/safety";

const fake = (answer: unknown): LabelProvider => ({
  model: "fake",
  complete: async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  },
});
const msg = (message: string) => ({ channel: "form", subject: null, message, attachment: null });

describe("safety rules", () => {
  it("catches the known emergencies", () => {
    expect(safetyCheck("We have no heat and it's freezing").map((h) => h.rule)).toEqual(["no heat"]);
    expect(safetyCheck("smell like rotten eggs near the furnace")[0].rule).toBe("gas");
    expect(safetyCheck("Our CO detector keeps going off")[0].rule).toBe("carbon monoxide");
    expect(safetyCheck("The outlet sparked")[0].rule).toBe("sparking");
    expect(safetyCheck("Sewage is coming up the drain")[0].rule).toBe("flood");
  });

  it("leaves ordinary messages alone", () => {
    expect(safetyCheck("Kitchen faucet dripping, any day next week works")).toEqual([]);
    expect(safetyCheck("Please quote a gas water heater")).toEqual([]);
  });
});

describe("labelMessage", () => {
  it("uses the AI's labels and records the prompt and model", async () => {
    const d = await labelMessage(msg("Quote for two outlets"), fake({ type: "Quote", urgency: "Non-urgent", reason: 'Asks for "a quote".' }));
    expect(d).toMatchObject({ type: "Quote", urgency: "Non-urgent", review: [], model: "fake", promptVersion: "label-v4" });
  });

  it("lets a safety rule raise urgency but never lower it, and sends the disagreement to review", async () => {
    const d = await labelMessage(msg("Strong gas smell in the kitchen"), fake({ type: "Repair", urgency: "Non-urgent", reason: "x" }));
    expect(d.urgency).toBe("Urgent");
    expect(d.review).toEqual(["disagrees_with_safety_rules"]);
    expect(d.reason).toMatch(/^Safety rule: gas/);
  });

  it("sends Other to review", async () => {
    const d = await labelMessage(msg("Apprentice position"), fake({ type: "Other", urgency: "Non-urgent", reason: "x" }));
    expect(d.review).toEqual(["other"]);
  });

  it("sends an invalid answer to review", async () => {
    const d = await labelMessage(msg("hello"), fake({ type: "Emergency", urgency: "Urgent", reason: "x" }));
    expect(d).toMatchObject({ type: null, review: ["invalid_result"] });
  });

  it("keeps working on safety rules alone when the AI is down or switched off", async () => {
    const down = await labelMessage(msg("No heat since last night"), fake(new Error("timeout")));
    expect(down).toMatchObject({ type: null, urgency: "Urgent", review: ["ai_unavailable"], error: "timeout" });
    const off = await labelMessage(msg("Billing question"), null);
    expect(off).toMatchObject({ urgency: "Non-urgent", review: ["ai_unavailable"], model: null });
  });
});
