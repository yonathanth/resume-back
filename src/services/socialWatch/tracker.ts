import type { SocialWatchAccount } from "@prisma/client";
import { prisma } from "../../db/client";
import type { SocialWatchConfig } from "./config";
import { escapeHtml } from "./telegram";
import type { FeedItem, SocialPlatform } from "./types";

// What happens with a feed once fetched: store its posts, announce the new
// ones, and announce a new post that is "taking off": doing better, this soon
// after posting, than the creator's usual post.

const HOUR = 3_600_000;
// The creator's "usual": the median of their posts older than two days.
const BASELINE_MIN_AGE = 48 * HOUR;
const BASELINE_MIN_POSTS = 3;
const BASELINE_POSTS = 30;

const LABEL: Record<string, string> = { youtube: "YouTube", instagram: "Instagram" };

/** The one number a post is judged by: views on YouTube, likes + comments on Instagram. */
export function metricOf(platform: string, p: { views: number | null; likes: number | null; comments: number | null }): number | null {
  if (platform === "youtube") return p.views ?? p.likes ?? null;
  if (p.likes == null && p.comments == null) return null;
  return (p.likes ?? 0) + (p.comments ?? 0);
}

export function median(values: (number | null)[]): number | null {
  const v = values.filter((x): x is number => x != null).sort((a, b) => a - b);
  if (v.length < BASELINE_MIN_POSTS) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** The threshold that applies at this age: the latest checkpoint already passed, or null before the first. */
export function thresholdAt(thresholds: SocialWatchConfig["hotThresholds"], ageHours: number) {
  let found: SocialWatchConfig["hotThresholds"][number] | null = null;
  for (const t of thresholds) if (t.hours <= ageHours) found = t;
  return found;
}

export function isTakingOff(metric: number, baseline: number, thresholds: SocialWatchConfig["hotThresholds"], ageHours: number, trackHours: number) {
  if (ageHours > trackHours || baseline <= 0) return false;
  const step = thresholdAt(thresholds, ageHours);
  return step != null && metric >= baseline * step.ratio;
}

// ---------------------------------------------------------------- messages

export const formatCount = (n: number | null) =>
  n == null ? "–" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n);

function ago(date: Date, now = Date.now()) {
  const mins = Math.max(0, Math.round((now - date.getTime()) / 60_000));
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  return h < 48 ? `${h}h ${mins % 60}m ago` : `${Math.floor(h / 24)}d ago`;
}

function statsLine(p: FeedItem) {
  const parts: string[] = [];
  if (p.views != null) parts.push(`${formatCount(p.views)} views`);
  if (p.likes != null) parts.push(`${formatCount(p.likes)} likes`);
  if (p.comments != null) parts.push(`${formatCount(p.comments)} comments`);
  return parts.join(" · ");
}

function shorten(t: string | null, max: number) {
  const s = (t ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function newPostMessage(platform: string, accountName: string, p: FeedItem, now = Date.now()) {
  const lines = [`🔔 <b>New ${escapeHtml(p.kind)}</b> · ${LABEL[platform] ?? platform} · <b>${escapeHtml(accountName)}</b>`, `Posted ${ago(p.publishedAt, now)}`];
  if (p.title) lines.push("", escapeHtml(shorten(p.title, 180)));
  const stats = statsLine(p);
  if (stats) lines.push("", stats);
  lines.push("", escapeHtml(p.url));
  return lines.join("\n");
}

export function takingOffMessage(platform: string, accountName: string, p: FeedItem, metric: number, baseline: number, ageHours: number) {
  const pct = Math.round((metric / baseline) * 100);
  const what = platform === "youtube" ? "views" : "likes + comments";
  const lines = [
    `🚀 <b>Taking off</b> · ${LABEL[platform] ?? platform} · <b>${escapeHtml(accountName)}</b>`,
    `${ageHours.toFixed(1)}h old and already at ${pct}% of this creator's usual ${what} (${formatCount(metric)} vs typical ${formatCount(Math.round(baseline))})`,
  ];
  if (p.title) lines.push("", escapeHtml(shorten(p.title, 120)));
  const stats = statsLine(p);
  if (stats) lines.push(stats);
  lines.push("", escapeHtml(p.url));
  return lines.join("\n");
}

// ---------------------------------------------------------------- storing a feed

export type Notify = (html: string) => Promise<boolean>;

/**
 * Stores a feed's posts and sends the alerts it calls for. The first time an
 * account is checked, its existing posts are stored silently. Returns how many
 * new-post alerts were sent.
 */
export async function processFeed(
  account: Pick<SocialWatchAccount, "id" | "platform" | "seeded" | "handle">,
  accountName: string,
  items: FeedItem[],
  config: Pick<SocialWatchConfig, "maxAgeHours" | "trackHours" | "hotThresholds">,
  notify: Notify | null,
): Promise<{ newPosts: number; alerted: number }> {
  const platform = account.platform as SocialPlatform;
  const now = Date.now();
  const known = await prisma.socialWatchPost.findMany({
    where: { platform, externalId: { in: items.map((i) => i.externalId) } },
    select: { externalId: true, hotAlertedAt: true },
  });
  const knownById = new Map(known.map((k) => [k.externalId, k]));

  const fresh: FeedItem[] = [];
  for (const item of items) {
    const stats = { views: item.views, likes: item.likes, comments: item.comments, statsUpdatedAt: new Date(now) };
    if (knownById.has(item.externalId)) {
      await prisma.socialWatchPost.update({ where: { platform_externalId: { platform, externalId: item.externalId } }, data: { ...stats, title: item.title } });
      continue;
    }
    await prisma.socialWatchPost.upsert({
      where: { platform_externalId: { platform, externalId: item.externalId } },
      create: { accountId: account.id, platform, externalId: item.externalId, title: item.title, url: item.url, kind: item.kind, publishedAt: item.publishedAt, ...stats },
      update: stats,
    });
    if (account.seeded && now - item.publishedAt.getTime() <= config.maxAgeHours * HOUR) fresh.push(item);
  }

  const latest = items.reduce<Date | null>((max, i) => (!max || i.publishedAt > max ? i.publishedAt : max), null);
  await prisma.socialWatchAccount.update({
    where: { id: account.id },
    data: { seeded: true, ...(latest ? { lastPostAt: latest } : {}) },
  });

  let alerted = 0;
  if (notify) {
    for (const item of fresh.sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime())) {
      if (await notify(newPostMessage(platform, accountName, item))) {
        alerted++;
        await prisma.socialWatchPost.update({ where: { platform_externalId: { platform, externalId: item.externalId } }, data: { alertedAt: new Date() } });
      }
    }
    await checkTakingOff(account, platform, accountName, items, knownById, config, notify);
  }
  return { newPosts: fresh.length, alerted };
}

async function checkTakingOff(
  account: Pick<SocialWatchAccount, "id">,
  platform: SocialPlatform,
  accountName: string,
  items: FeedItem[],
  knownById: Map<string, { hotAlertedAt: Date | null }>,
  config: Pick<SocialWatchConfig, "trackHours" | "hotThresholds">,
  notify: Notify,
) {
  let baseline: number | null | undefined;
  for (const item of items) {
    const ageHours = (Date.now() - item.publishedAt.getTime()) / HOUR;
    if (ageHours > config.trackHours || !thresholdAt(config.hotThresholds, ageHours)) continue;
    if (knownById.get(item.externalId)?.hotAlertedAt) continue;
    const metric = metricOf(platform, item);
    if (metric == null) continue;

    if (baseline === undefined) {
      const rows = await prisma.socialWatchPost.findMany({
        where: { accountId: account.id, publishedAt: { lt: new Date(Date.now() - BASELINE_MIN_AGE) } },
        orderBy: { publishedAt: "desc" },
        take: BASELINE_POSTS,
        select: { views: true, likes: true, comments: true },
      });
      baseline = median(rows.map((r) => metricOf(platform, r)));
    }
    if (!baseline) return; // Not enough history yet to know what "usual" is.

    if (isTakingOff(metric, baseline, config.hotThresholds, ageHours, config.trackHours)) {
      // Claimed before sending, so it's announced at most once even if two checks overlap.
      const claimed = await prisma.socialWatchPost.updateMany({
        where: { platform, externalId: item.externalId, hotAlertedAt: null },
        data: { hotAlertedAt: new Date() },
      });
      if (claimed.count) await notify(takingOffMessage(platform, accountName, item, metric, baseline, ageHours));
    }
  }
}
