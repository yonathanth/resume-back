import type { FeedItem } from "./types";

// Instagram through the official Graph API "Business Discovery" endpoint: our
// own professional account (Creator/Business, linked to a Facebook Page) looks
// up other public professional accounts' latest posts. Needs a Page token with
// instagram_basic + pages_read_engagement, and the Meta app needs Advanced
// Access for them (Business Verification + App Review); until then every
// lookup fails with code 10.

export const GRAPH_VERSION = "v27.0";
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
const MEDIA_FIELDS = "id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count";

/** "@name", "instagram.com/name/" or "name" → "name", or null if it can't be a username. */
export function normalizeInstagramHandle(input: string): string | null {
  const s = input.trim();
  const fromUrl = s.match(/instagram\.com\/([A-Za-z0-9._]{1,30})\/?/i)?.[1];
  const name = (fromUrl ?? s.replace(/^@/, "")).toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(name) ? name : null;
}

export class InstagramApiError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly subcode?: number,
  ) {
    super(message);
  }
  /** The whole integration is stuck (bad token, app not approved, rate limited), not just this account. */
  get pausesEverything(): boolean {
    return this.code === 190 || this.code === 10 || this.code === 4 || this.code === 17 || this.code === 32 || this.code === 613 || this.code === 80002;
  }
  get pauseReason(): string {
    if (this.code === 190) return "The Instagram token was rejected. Paste a new one in the Instagram settings.";
    if (this.code === 10)
      return "Meta hasn't approved this app for looking up other accounts yet (needs Advanced Access via Business Verification and App Review).";
    return "Instagram's rate limit was reached.";
  }
  get pauseMinutes(): number {
    return this.code === 190 || this.code === 10 ? 6 * 60 : 30;
  }
}

async function graph<T>(path: string, token: string): Promise<{ data: T; usage: number }> {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${GRAPH}/${path}${sep}access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(20_000) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; error_user_msg?: string; code?: number; error_subcode?: number } };
  // The token is in the URL: errors only ever carry Meta's message.
  if (data.error) throw new InstagramApiError(data.error.error_user_msg || data.error.message || "Instagram API error", data.error.code, data.error.error_subcode);
  return { data, usage: usagePercent(res.headers) };
}

/** The highest usage Meta reports in its rate-limit headers, 0–100. */
export function usagePercent(headers: Headers): number {
  let peak = 0;
  for (const name of ["x-business-use-case-usage", "x-app-usage"]) {
    const raw = headers.get(name);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const entries = name === "x-app-usage" ? [parsed] : Object.values(parsed as Record<string, unknown[]>).flat();
      for (const u of entries as Record<string, number>[]) {
        peak = Math.max(peak, u.call_count ?? 0, u.total_time ?? 0, u.total_cputime ?? 0);
      }
    } catch {
      // Header format changed: ignore.
    }
  }
  return peak;
}

/**
 * Which Instagram account a Page token reads through. Accepts a Page token
 * (its /me is the Page) and returns the linked Instagram professional account.
 */
export async function resolveInstagramAccount(token: string): Promise<{ id: string; username: string }> {
  const { data } = await graph<{ instagram_business_account?: { id: string; username?: string }; name?: string }>(
    "me?fields=name,instagram_business_account{id,username}",
    token,
  );
  const ig = data.instagram_business_account;
  if (!ig) throw new InstagramApiError("This token's Facebook Page has no Instagram professional account linked. Use the Page token of the Page linked to Instagram.");
  return { id: ig.id, username: ig.username ?? ig.id };
}

interface DiscoveryMedia {
  id: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  permalink: string;
  timestamp: string;
  like_count?: number;
  comments_count?: number;
}

export function mapInstagramMedia(media: DiscoveryMedia[]): FeedItem[] {
  return media
    .filter((m) => m.id && m.permalink && Number.isFinite(Date.parse(m.timestamp)))
    .map((m) => ({
      externalId: m.id,
      title: m.caption?.trim() || null,
      url: m.permalink,
      kind: m.media_product_type === "REELS" ? "reel" : m.media_type === "CAROUSEL_ALBUM" ? "carousel" : "post",
      publishedAt: new Date(m.timestamp),
      views: null,
      // Missing when the creator hides like counts.
      likes: m.like_count ?? null,
      comments: m.comments_count ?? null,
    }));
}

export async function fetchInstagramAccount(username: string, igUserId: string, token: string) {
  const fields = `business_discovery.username(${username}){username,name,media.limit(12){${MEDIA_FIELDS}}}`;
  const { data, usage } = await graph<{ business_discovery?: { username?: string; name?: string; media?: { data?: DiscoveryMedia[] } } }>(
    `${igUserId}?fields=${encodeURIComponent(fields)}`,
    token,
  );
  const bd = data.business_discovery;
  return {
    name: bd?.username ? `@${bd.username}` : `@${username}`,
    items: mapInstagramMedia(bd?.media?.data ?? []),
    usage,
  };
}
