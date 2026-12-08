import type { SocialWatchAccount } from "@prisma/client";
import { prisma } from "../../db/client";
import { loadSocialWatch } from "./config";
import { InstagramApiError, fetchInstagramAccount } from "./instagram";
import { queueAlert, escapeHtml } from "./telegram";
import { processFeed, type Notify } from "./tracker";
import { fetchYoutubeChannel, resolveChannelId } from "./youtube";

// The Social watch background job. Every TICK it checks the YouTube channels
// that are due (all of them every youtubePollMinutes) and one Instagram
// account (spread so each is checked once per instagramCycleMinutes and Meta's
// ~200 calls/hour is never reached). Off until an admin turns it on.
//
// An account is claimed by setting lastCheckedAt before it's checked, so two
// servers never check the same account at the same time.

const TICK_MS = 20_000;
const FIRST_TICK_DELAY_MS = 30_000;
const MIN_INSTAGRAM_GAP_MS = 20_000;
const YOUTUBE_CONCURRENCY = 4;

export const socialWatchStatus = {
  lastTickAt: null as Date | null,
  lastYoutubeRunAt: null as Date | null,
  instagramPausedUntil: null as Date | null,
  instagramPauseReason: null as string | null,
};

let nextInstagramAt = 0;
let running = false;

/** The function that sends alerts, or null when Telegram isn't set up (posts are still stored). */
async function notifier(): Promise<Notify | null> {
  const { config, secrets } = await loadSocialWatch();
  if (!config.enabled || !secrets.telegramBotToken || !config.telegramChatId) return null;
  const token = secrets.telegramBotToken;
  const chat = config.telegramChatId;
  return (html) => queueAlert(token, chat, html);
}

async function claim(account: SocialWatchAccount, notBefore: Date): Promise<boolean> {
  const { count } = await prisma.socialWatchAccount.updateMany({
    where: { id: account.id, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: notBefore } }] },
    data: { lastCheckedAt: new Date() },
  });
  return count === 1;
}

export type CheckResult = { ok: true; newPosts: number; alerted: number; seeded: boolean } | { ok: false; error: string };

/** Checks one account now. Used by the runner and by "Check now" in the admin. */
export async function checkAccount(account: SocialWatchAccount): Promise<CheckResult> {
  const { config, secrets } = await loadSocialWatch();
  const notify = await notifier();
  try {
    let name: string;
    let items;
    if (account.platform === "youtube") {
      const channelId = account.externalId ?? (await resolveChannelId(account.handle));
      if (channelId !== account.externalId) await prisma.socialWatchAccount.update({ where: { id: account.id }, data: { externalId: channelId } });
      const feed = await fetchYoutubeChannel(channelId);
      name = feed.name || account.handle;
      items = feed.items;
    } else {
      if (!secrets.instagramAccessToken || !secrets.instagramUserId) throw new Error("Instagram isn't connected: add the Instagram token in the settings.");
      const result = await fetchInstagramAccount(account.handle, secrets.instagramUserId, secrets.instagramAccessToken);
      ({ name, items } = result);
      if (result.usage >= 85) pauseInstagram(15, `Instagram usage at ${result.usage}% of Meta's limit.`, false);
    }
    const wasSeeded = account.seeded;
    const { newPosts, alerted } = await processFeed(account, name, items, config, notify);
    await prisma.socialWatchAccount.update({
      where: { id: account.id },
      data: { displayName: name, lastSuccessAt: new Date(), lastError: null },
    });
    return { ok: true, newPosts, alerted, seeded: !wasSeeded };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof InstagramApiError && err.pausesEverything) pauseInstagram(err.pauseMinutes, err.pauseReason, true);
    await prisma.socialWatchAccount.update({ where: { id: account.id }, data: { lastError: message.slice(0, 500) } });
    return { ok: false, error: message };
  }
}

function pauseInstagram(minutes: number, reason: string, tellTelegram: boolean) {
  const alreadyKnown = socialWatchStatus.instagramPauseReason === reason;
  socialWatchStatus.instagramPausedUntil = new Date(Date.now() + minutes * 60_000);
  socialWatchStatus.instagramPauseReason = reason;
  console.warn(`[social-watch] Instagram paused ${minutes} min: ${reason}`);
  if (tellTelegram && !alreadyKnown) {
    void notifier().then((notify) => notify?.(`⚠️ <b>Instagram watcher paused</b>\n${escapeHtml(reason)}\nRetrying in ${minutes >= 60 ? `${minutes / 60}h` : `${minutes} min`}.`));
  }
}

async function runYoutube(pollMinutes: number) {
  const notBefore = new Date(Date.now() - pollMinutes * 60_000 + TICK_MS);
  const due = await prisma.socialWatchAccount.findMany({
    where: { platform: "youtube", active: true, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: notBefore } }] },
    orderBy: { lastCheckedAt: { sort: "asc", nulls: "first" } },
    take: 200,
  });
  for (let i = 0; i < due.length; i += YOUTUBE_CONCURRENCY) {
    await Promise.all(
      due.slice(i, i + YOUTUBE_CONCURRENCY).map(async (account) => {
        if (await claim(account, notBefore)) await checkAccount(account);
      }),
    );
  }
  if (due.length) socialWatchStatus.lastYoutubeRunAt = new Date();
}

async function runInstagram(cycleMinutes: number) {
  if (Date.now() < nextInstagramAt) return;
  if (socialWatchStatus.instagramPausedUntil && socialWatchStatus.instagramPausedUntil.getTime() > Date.now()) return;
  const active = await prisma.socialWatchAccount.count({ where: { platform: "instagram", active: true } });
  if (!active) return;
  const gap = Math.max(MIN_INSTAGRAM_GAP_MS, (cycleMinutes * 60_000) / active);
  nextInstagramAt = Date.now() + gap;

  const notBefore = new Date(Date.now() - gap);
  const account = await prisma.socialWatchAccount.findFirst({
    where: { platform: "instagram", active: true, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: notBefore } }] },
    orderBy: { lastCheckedAt: { sort: "asc", nulls: "first" } },
  });
  if (!account || !(await claim(account, notBefore))) return;
  const result = await checkAccount(account);
  // A check that worked means Meta is answering again.
  if (result.ok && socialWatchStatus.instagramPausedUntil) {
    socialWatchStatus.instagramPausedUntil = null;
    socialWatchStatus.instagramPauseReason = null;
  }
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const { config, secrets } = await loadSocialWatch();
    socialWatchStatus.lastTickAt = new Date();
    if (!config.enabled) return;
    await runYoutube(config.youtubePollMinutes);
    if (secrets.instagramAccessToken && secrets.instagramUserId) await runInstagram(config.instagramCycleMinutes);
  } catch (err) {
    console.error("[social-watch] run failed", err);
  } finally {
    running = false;
  }
}

export function startSocialWatch() {
  setTimeout(() => void tick(), FIRST_TICK_DELAY_MS).unref();
  setInterval(() => void tick(), TICK_MS).unref();
}

/** Lets the admin's "Resume now" skip a pause (e.g. after pasting a new token). */
export function clearInstagramPause() {
  socialWatchStatus.instagramPausedUntil = null;
  socialWatchStatus.instagramPauseReason = null;
  nextInstagramAt = 0;
}
