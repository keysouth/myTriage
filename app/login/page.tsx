import { redirect } from "next/navigation";
import { currentStaff } from "@/lib/session";
import LoginForm from "./LoginForm";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ expired?: string }> }) {
  if (await currentStaff()) redirect("/review");
  const { expired } = await searchParams;
  return (
    <div className="signin">
      <h1>Sign in</h1>
      {expired ? <p className="msg-err">That link was already used or has expired. Ask for a new one.</p> : null}
      <p className="small">Only invited Quillmoor staff can sign in.</p>
      <LoginForm />
    </div>
  );
}
