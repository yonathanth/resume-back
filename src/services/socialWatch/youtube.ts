import type { FeedItem } from "./types";

// YouTube through each channel's public RSS feed: no API key, no quota. The
// feed lists the latest 15 uploads (Shorts included) with views and likes.

const UA = "Mozilla/5.0 (compatible; GoMoxie social-watch)";
const CHANNEL_ID = /^UC[\w-]{22}$/;

/** "@Handle", a channel/handle URL, or a bare "UC…" ID → the canonical form we store, or null. */
export function normalizeYoutubeHandle(input: string): string | null {
  const s = input.trim();
  const id = s.match(/(?:^|\/channel\/)(UC[\w-]{22})(?:[/?#]|$)/)?.[1];
  if (id) return id;
  const handle = s.match(/^@([\w.-]{3,100})$/)?.[1] ?? s.match(/youtube\.com\/@([\w.-]{3,100})/i)?.[1];
  if (handle) return `@${handle}`;
  // A bare name without "@".
  if (/^[\w.-]{3,100}$/.test(s)) return `@${s}`;
  return null;
}

/** The channel ID behind an "@handle" (a stored "UC…" ID is returned as is). */
export async function resolveChannelId(handle: string): Promise<string> {
  if (CHANNEL_ID.test(handle)) return handle;
  const res = await fetch(`https://www.youtube.com/${encodeURIComponent(handle)}`, {
    headers: { "user-agent": UA, "accept-language": "en", cookie: "CONSENT=YES+1; SOCS=CAI" },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) throw new Error(`YouTube channel ${handle} not found`);
  if (!res.ok) throw new Error(`YouTube answered ${res.status}`);
  const html = await res.text();
  const id =
    html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/)?.[1] ??
    html.match(/"externalId":"(UC[\w-]{22})"/)?.[1] ??
    html.match(/"channelId":"(UC[\w-]{22})"/)?.[1];
  if (!id) throw new Error(`Couldn't find the channel ID for ${handle}`);
  return id;
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))?.[1];
const attr = (xml: string, name: string, attribute: string) =>
  xml.match(new RegExp(`<${name}\\s[^>]*\\b${attribute}="([^"]*)"`))?.[1];
const int = (v: string | undefined) => (v == null || v === "" ? null : Number.parseInt(v, 10));

/** Parses a channel's Atom feed. The feed's format is fixed and simple, so no XML library. */
export function parseYoutubeFeed(xml: string): { name: string | null; items: FeedItem[] } {
  const head = xml.split("<entry>")[0];
  const name = tag(tag(head, "author") ?? "", "name") ?? tag(head, "title") ?? null;
  const items: FeedItem[] = [];
  for (const chunk of xml.split("<entry>").slice(1)) {
    const entry = chunk.split("</entry>")[0];
    const id = tag(entry, "yt:videoId");
    const published = Date.parse(tag(entry, "published") ?? "");
    if (!id || !Number.isFinite(published)) continue;
    const link = entry.match(/<link\s[^>]*rel="alternate"[^>]*href="([^"]+)"/)?.[1] ?? attr(entry, "link", "href") ?? "";
    items.push({
      externalId: id,
      title: decode(tag(entry, "title") ?? "").trim() || null,
      url: decode(link) || `https://www.youtube.com/watch?v=${id}`,
      kind: link.includes("/shorts/") ? "short" : "video",
      publishedAt: new Date(published),
      views: int(attr(entry, "media:statistics", "views")),
      likes: int(attr(entry, "media:starRating", "count")),
      comments: null,
    });
  }
  return { name: name ? decode(name).trim() : null, items };
}

export async function fetchYoutubeChannel(channelId: string) {
  const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, {
    headers: { "user-agent": UA },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) throw new Error("Channel feed not found (channel removed or ID wrong)");
  if (!res.ok) throw new Error(`YouTube feed answered ${res.status}`);
  return parseYoutubeFeed(await res.text());
}
