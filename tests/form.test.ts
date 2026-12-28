import { describe, expect, it } from "vitest";
import { formSubmission } from "@/lib/form";

const base = { submission_id: "6f1c1b8e-2c1a-4d2a-9a51-3c2f0e1b7a10", name: "Ana", message: "No heat" };

describe("formSubmission", () => {
  it("accepts an email or a phone number", () => {
    expect(formSubmission.safeParse({ ...base, email: "ana@example.com" }).success).toBe(true);
    expect(formSubmission.safeParse({ ...base, phone: "555-0100" }).success).toBe(true);
  });
  it("needs at least one way to reach the customer", () => {
    expect(formSubmission.safeParse(base).success).toBe(false);
  });
  it("needs a submission ID", () => {
    const { submission_id, ...rest } = base;
    expect(formSubmission.safeParse({ ...rest, phone: "555-0100" }).success).toBe(false);
  });
});
