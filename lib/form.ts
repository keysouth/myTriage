import { z } from "zod";

/** What the website form sends. Only checked here; the raw body is what is saved. */
export const formSubmission = z.object({
  submission_id: z.uuid(),
  name: z.string().trim().min(1).max(200),
  email: z.email().max(320).optional().or(z.literal("")),
  phone: z.string().trim().max(40).optional(),
  message: z.string().trim().min(1).max(10_000),
}).refine((f) => Boolean(f.email) || Boolean(f.phone), {
  message: "Give an email address or a phone number",
});

export const MAX_FORM_BYTES = 64 * 1024;
