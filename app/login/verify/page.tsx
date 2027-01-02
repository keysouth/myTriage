import { signIn } from "../../actions";

export const dynamic = "force-dynamic";

// Opening the link only shows this button. Signing in takes a click, so email scanners
// that open links automatically can't use up the one-time link.
export default async function VerifyPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <div className="signin">
      <h1>Sign in</h1>
      <p className="small">Continue to the Quillmoor request triage screens.</p>
      <form action={signIn}>
        <input type="hidden" name="token" value={token ?? ""} />
        <button className="btn primary block">Continue</button>
      </form>
    </div>
  );
}
