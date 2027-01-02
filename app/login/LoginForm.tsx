"use client";

import { useActionState } from "react";
import { askForLink } from "../actions";

export default function LoginForm() {
  const [state, action, pending] = useActionState(askForLink, { sent: false });
  if (state.sent) return <p>If that address belongs to invited staff, a sign-in link is on its way. It works once and expires in 15 minutes.</p>;
  return (
    <form action={action}>
      <label htmlFor="email" className="lbl">Work email</label>
      <input id="email" name="email" type="email" required autoComplete="email" />
      <button className="btn primary block" disabled={pending}>{pending ? "Sending…" : "Email me a sign-in link"}</button>
      {state.error ? <p className="msg-err">{state.error}</p> : null}
    </form>
  );
}
