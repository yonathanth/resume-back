// Sends Social watch alerts with the Telegram Bot API. One message at a time,
// about one a second, so a burst of new posts never trips Telegram's limits.

export const escapeHtml = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export class TelegramError extends Error {
  constructor(
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

export async function telegramApi<T = unknown>(token: string, method: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } };
  // The token is part of the URL: never put the URL in an error.
  if (!data.ok) throw new TelegramError(data.description || `Telegram ${method} failed (${res.status})`, data.parameters?.retry_after);
  return data.result as T;
}

export async function sendTelegram(token: string, chatId: string, html: string, preview = true) {
  await telegramApi(token, "sendMessage", {
    chat_id: chatId,
    text: html,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: !preview },
  });
}

/** The chat's title, to confirm the bot can see it. */
export async function describeChat(token: string, chatId: string): Promise<{ id: number; title: string; type: string }> {
  const chat = await telegramApi<{ id: number; title?: string; username?: string; type: string }>(token, "getChat", { chat_id: chatId });
  return { id: chat.id, title: chat.title ?? chat.username ?? String(chat.id), type: chat.type };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Item = { token: string; chatId: string; html: string; preview: boolean; resolve: (ok: boolean) => void };
const queue: Item[] = [];
let draining = false;

/** Queues an alert; resolves true once Telegram accepted it. */
export function queueAlert(token: string, chatId: string, html: string, preview = true): Promise<boolean> {
  return new Promise((resolve) => {
    queue.push({ token, chatId, html, preview, resolve });
    void drain();
  });
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const item = queue[0];
      try {
        await sendTelegram(item.token, item.chatId, item.html, item.preview);
        queue.shift();
        item.resolve(true);
        await sleep(1100);
      } catch (err) {
        if (err instanceof TelegramError && err.retryAfter && err.retryAfter < 120) {
          await sleep((err.retryAfter + 1) * 1000);
          continue;
        }
        console.error("[social-watch] Telegram send failed:", err instanceof Error ? err.message : err);
        queue.shift();
        item.resolve(false);
      }
    }
  } finally {
    draining = false;
  }
}
