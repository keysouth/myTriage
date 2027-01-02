"use client";

import { useState } from "react";

export default function ContactForm() {
  // One ID per filled-in form: pressing Send twice, or a retry, is saved once.
  const [submissionId, setSubmissionId] = useState(() => crypto.randomUUID());
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState("");

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus("sending");
    const form = e.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const res = await fetch("/api/intake/form", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...data, submission_id: submissionId }),
    });
    if (res.ok) {
      setStatus("sent");
      form.reset();
      setSubmissionId(crypto.randomUUID());
    } else {
      const body = await res.json().catch(() => ({}));
      setError(body.issues?.join(". ") ?? body.error ?? "Something went wrong");
      setStatus("error");
    }
  }

  const field = { display: "block", width: "100%", margin: "4px 0 12px", padding: 8 } as const;
  return (
    <form onSubmit={onSubmit}>
      <label>Name<input name="name" required style={field} /></label>
      <label>Email<input name="email" type="email" style={field} /></label>
      <label>Phone<input name="phone" type="tel" style={field} /></label>
      <label>How can we help?<textarea name="message" required rows={6} style={field} /></label>
      <button type="submit" disabled={status === "sending"}>Send</button>
      {status === "sent" && <p>Thanks, we have your message.</p>}
      {status === "error" && <p style={{ color: "#b60205" }}>{error}</p>}
    </form>
  );
}
