import { describe, expect, it } from "vitest";
import { PROMPT_VERSION } from "@/lib/prompt";
import type { LabelProvider } from "@/lib/ai/provider";
import { checkContact, labelMessage } from "@/lib/labeler";
import { safetyCheck } from "@/lib/safety";

const fake = (answer: unknown): LabelProvider => ({
  model: "fake",
  complete: async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  },
});
const none = { name: null, phone: null, address: null, problem: null };
const msg = (message: string) => ({ channel: "form", subject: null, message, attachment: null });

describe("safety rules", () => {
  it("catches the known emergencies", () => {
    expect(safetyCheck("We have no heat and it's freezing").map((h) => h.rule)).toEqual(["no heat"]);
    expect(safetyCheck("smell like rotten eggs near the furnace")[0].rule).toBe("gas");
    expect(safetyCheck("Our CO detector keeps going off")[0].rule).toBe("carbon monoxide");
    expect(safetyCheck("The outlet sparked")[0].rule).toBe("sparking");
    expect(safetyCheck("Sewage is coming up the drain")[0].rule).toBe("flood");
    for (const t of ["Water is pouring through the ceiling", "water coming in under the back door", "the roof is leaking through the ceiling", "Our ceiling is bulging"]) {
      expect(safetyCheck(t).map((h) => h.rule)).toContain("flood");
    }
    for (const t of ["Can you quote pouring a new concrete pad?", "The faucet is dripping a little", "Water heater quote please"]) {
      expect(safetyCheck(t)).toEqual([]);
    }
  });

  it("leaves ordinary messages alone", () => {
    expect(safetyCheck("Kitchen faucet dripping, any day next week works")).toEqual([]);
    expect(safetyCheck("Please quote a gas water heater")).toEqual([]);
  });
});

describe("labelMessage", () => {
  it("uses the AI's labels and records the prompt and model", async () => {
    const d = await labelMessage(msg("Quote for two outlets"), fake({ type: "Quote", urgency: "Non-urgent", reason: 'Asks for "a quote".', ...none }));
    expect(d).toMatchObject({ type: "Quote", urgency: "Non-urgent", review: [], model: "fake", promptVersion: PROMPT_VERSION });
  });

  it("lets a safety rule raise urgency but never lower it, and sends the disagreement to review", async () => {
    const d = await labelMessage(msg("Strong gas smell in the kitchen"), fake({ type: "Repair", urgency: "Non-urgent", reason: "x", ...none }));
    expect(d.urgency).toBe("Urgent");
    expect(d.review).toEqual(["disagrees_with_safety_rules"]);
    expect(d.reason).toMatch(/^Safety rule: gas/);
  });

  it("sends Other to review", async () => {
    const d = await labelMessage(msg("Apprentice position"), fake({ type: "Other", urgency: "Non-urgent", reason: "x", ...none }));
    expect(d.review).toEqual(["other"]);
  });

  it("sends an invalid answer to review", async () => {
    const d = await labelMessage(msg("hello"), fake({ type: "Emergency", urgency: "Urgent", reason: "x", ...none }));
    expect(d).toMatchObject({ type: null, review: ["invalid_result"] });
  });

  it("keeps working on safety rules alone when the AI is down or switched off", async () => {
    const down = await labelMessage(msg("No heat since last night"), fake(new Error("timeout")));
    expect(down).toMatchObject({ type: null, urgency: "Urgent", review: ["ai_unavailable"], error: "timeout" });
    const off = await labelMessage(msg("Billing question"), null);
    expect(off).toMatchObject({ urgency: "Non-urgent", review: ["ai_unavailable"], model: null });
  });

  it("keeps contact details only when they appear in the message", async () => {
    const text = "Burst pipe at 41 Alder Lane. Call Dana on 555-0142.";
    const d = await labelMessage(msg(text), fake({
      type: "Repair", urgency: "Urgent", reason: "x",
      name: "Dana Whitfield", phone: "555-0142", address: "41 Alder Lane", problem: "Burst pipe",
    }));
    // "Dana Whitfield" is a guess at the surname, so it is dropped.
    expect(d.contact).toEqual({ name: null, phone: "555-0142", address: "41 Alder Lane", problem: "Burst pipe" });
  });
});

describe("checkContact", () => {
  it("drops a phone with too few digits and blanks missing fields", () => {
    expect(checkContact({ name: "Ann", phone: "12", address: null, problem: " " }, "Ann here, call 12"))
      .toEqual({ name: "Ann", phone: null, address: null, problem: null });
  });
});
