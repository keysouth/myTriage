// Slack posting (Req5). The rest of the app only sees the Chat interface, so tests use a
// stand-in and another chat tool could be swapped in.

export interface Chat {
  /** Posts a message; returns where it went, for later updates. */
  post(channel: string, text: string): Promise<{ channel: string; ts: string }>;
  update(channel: string, ts: string, text: string): Promise<void>;
}

export class ChatRetryable extends Error {}

/** Slack through a bot token with chat:write. The bot must be invited to the channel. */
export function slackChat(token: string): Chat {
  async function call(method: string, body: Record<string, unknown>) {
    let res: Response;
    try {
      res = await fetch(`https://slack.com/api/${method}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ ...body, unfurl_links: false, unfurl_media: false }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new ChatRetryable(`Slack unreachable: ${e instanceof Error ? e.message : e}`);
    }
    if (res.status === 429 || res.status >= 500) throw new ChatRetryable(`Slack ${method} failed: ${res.status}`);
    const r = (await res.json()) as { ok: boolean; error?: string; channel?: string; ts?: string };
    if (!r.ok) {
      const retry = ["ratelimited", "service_unavailable", "internal_error", "fatal_error", "request_timeout"].includes(r.error ?? "");
      throw new (retry ? ChatRetryable : Error)(`Slack ${method} failed: ${r.error}`);
    }
    return r;
  }
  return {
    async post(channel, text) {
      const r = await call("chat.postMessage", { channel, text });
      return { channel: r.channel!, ts: r.ts! };
    },
    async update(channel, ts, text) {
      await call("chat.update", { channel, ts, text });
    },
  };
}

export function chatFromEnv(): { chat: Chat; urgentChannel: string; alertsChannel: string | null } | null {
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = process.env.SLACK_URGENT_CHANNEL;
  return token && channel ? { chat: slackChat(token), urgentChannel: channel, alertsChannel: process.env.SLACK_ALERTS_CHANNEL || null } : null;
}

// --- what a post says (Req5-R2) ---

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Phone numbers stay behind the link (Req5-R2), even when the reason quotes them. */
export function hidePhones(s: string): string {
  return s.replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, "[phone]");
}

/** The town from a free-text address such as "12 Elm St, Springfield, IL 62704". */
export function townOf(address: string | null | undefined): string | null {
  const parts = (address ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  // With three or more parts the town comes before the state; with two it is the last part.
  let town = parts.length >= 3 ? parts[parts.length - 2] : parts[1];
  town = town.replace(/\s+\b[A-Z]{2}\b(\s+\d{5}(-\d{4})?)?$/, "").replace(/\s+\d{5}(-\d{4})?$/, "").trim();
  return town && !/\d/.test(town) ? town : null;
}

export interface PostState {
  type: string | null;
  urgency: string;
  reason: string;
  name: string | null;
  town: string | null;
  link: string;
  /** null while nobody has reviewed it. */
  review: { by: string; action: "approve" | "correct" } | null;
  /** Safety rules that fired, shown when the post goes out before review (Req6-R2). */
  safetyRules: string[];
  /** The label needed no review (the agent acted alone). */
  auto: boolean;
}

export function renderPost(s: PostState): string {
  const who = esc(s.name ?? "Unknown customer") + (s.town ? `, ${esc(s.town)}` : "");
  const head = `*${esc(s.type ?? "Unlabeled")}* · ${who}`;
  const reason = esc(hidePhones(s.reason));
  const link = `<${s.link}|Open the message>`;
  if (s.urgency !== "Urgent") {
    // Req7-R5: a correction away from urgent marks the post rather than deleting it.
    return `:white_check_mark: *Corrected: no longer urgent* (by ${esc(s.review?.by ?? "staff")})\n~${head}~\n${link}`;
  }
  let status: string;
  if (s.review) status = `:white_check_mark: Reviewed by ${esc(s.review.by)}${s.review.action === "correct" ? " (corrected)" : ""}`;
  else if (s.auto) status = "Labeled automatically";
  else status = `:warning: *Unreviewed*: posted at once because a safety rule fired (${esc(s.safetyRules.join(", "))})`;
  return `:rotating_light: *Urgent* · ${head}\n${reason}\n${status}\n${link}`;
}
