// Safety rules: plain keyword checks that run before the AI and can only raise urgency.
// A match is always urgent, whatever the AI says (Req2: "a gas leak is never missed").

export interface SafetyHit {
  rule: string;
  /** The words in the message that matched, quoted in the reason. */
  matched: string;
}

const RULES: { rule: string; pattern: RegExp }[] = [
  { rule: "gas", pattern: /\b(gas (smell|leak)|smell(s|ing)? (of |like )?gas|rotten[- ]eggs?)\b/i },
  { rule: "carbon monoxide", pattern: /\b(carbon monoxide|co (alarm|detector))\b/i },
  // Water coming into the house, in the words people use (decision 2027-01-01).
  { rule: "flood", pattern: /\b(flood(ed|ing)?|burst( pipe)?|water everywhere|sewage|water (is |was )?(pouring|gushing|coming (in|through)|leaking (in|through))|pouring (in|through|from the ceiling)|(leak(s|ing)?|dripping|coming) through the ceiling|ceiling is (leaking|caving|bulging))\b/i },
  // Decision 2026-12-28: "no heat" alone makes a message urgent for the MVP.
  { rule: "no heat", pattern: /\bno heat\b/i },
  { rule: "sparking", pattern: /\b(spark(s|ed|ing)?|burning smell|smell(s|ing)? (of )?burning)\b/i },
];

export function safetyCheck(text: string): SafetyHit[] {
  const hits: SafetyHit[] = [];
  for (const { rule, pattern } of RULES) {
    const m = text.match(pattern);
    if (m) hits.push({ rule, matched: m[0] });
  }
  return hits;
}
