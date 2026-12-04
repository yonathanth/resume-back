import { env } from "../../config/env";
import { prisma } from "../../db/client";
import { resolveAccess } from "../access.service";
import { jobAlertEmail } from "../email/templates";
import { sendEmail } from "../email/send";
import { unsubscribeUrl } from "../notification.service";
import { matchesState, refreshMatches } from "./match.service";

// Job alert emails: new matches since the last alert. Free gets a weekly
// email with its top FREE_ALERT_JOBS; Pro chooses daily or weekly and sees
// every new match's score. Nothing new above MIN_SCORE: no email (but the
// clock still moves, so the next one covers only newer jobs).

export const ALERT_FREQUENCIES = ["off", "daily", "weekly"] as const;
export type AlertFrequency = (typeof ALERT_FREQUENCIES)[number];

const DAY_MS = 24 * 60 * 60_000;
const PERIOD_MS: Record<Exclude<AlertFrequency, "off">, number> = { daily: DAY_MS, weekly: 7 * DAY_MS };
const FREE_ALERT_JOBS = 5;
const PRO_ALERT_JOBS = 10;
const MIN_SCORE = 50;
// Users handled per background tick; each may need a match refresh (an AI call).
const USERS_PER_TICK = 25;
const TICK_INTERVAL_MS = 15 * 60_000;
const FIRST_TICK_DELAY_MS = 90_000;
// Resend's default limit is 2 requests per second.
const SEND_INTERVAL_MS = 550;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "London, UK · Paris, France · Berlin…" → "London, UK · Paris, France +4 more". */
export function shortLocation(text: string | null): string | null {
  if (!text) return null;
  const parts = text.split(" · ");
  return parts.length <= 2 ? text : `${parts.slice(0, 2).join(" · ")} +${parts.length - 2} more`;
}

/** The frequency that actually applies: daily is Pro's; Free gets weekly. */
export function effectiveFrequency(chosen: string, isPro: boolean): AlertFrequency {
  if (chosen === "off") return "off";
  if (chosen === "daily" && isPro) return "daily";
  return "weekly";
}

/** Whether a user's next alert is due. A first alert waits a day after they set up matching. */
export function isAlertDue(frequency: AlertFrequency, sentAt: Date | null, createdAt: Date, now = Date.now()): boolean {
  if (frequency === "off") return false;
  const since = sentAt ?? createdAt;
  const wait = sentAt ? PERIOD_MS[frequency] : DAY_MS;
  return now - since.getTime() >= wait - 30 * 60_000;
}

export type AlertOutcome = "sent" | "nothing_new" | "skipped" | "failed";

/** Works out and sends one user's alert. Moves alertsSentAt forward unless sending failed. */
export async function sendJobAlert(userId: string): Promise<AlertOutcome> {
  const [user, prefs, access] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { email: true, firstName: true, status: true, emailVerifiedAt: true } }),
    prisma.jobPreferences.findUnique({ where: { userId }, select: { alertFrequency: true, alertsSentAt: true, createdAt: true } }),
    resolveAccess(userId),
  ]);
  if (!user || !prefs || user.status !== "ACTIVE" || !user.emailVerifiedAt) return "skipped";
  const isPro = Boolean(access?.isPaid);
  if (effectiveFrequency(prefs.alertFrequency, isPro) === "off") return "skipped";

  // Fresh matches first, so this week's new jobs are in them.
  const state = await matchesState(userId);
  if (state.status === "needs_profile") return "skipped";
  if (state.status === "stale") await refreshMatches(userId);

  const since = prefs.alertsSentAt ?? prefs.createdAt;
  const fresh = await prisma.jobMatch.findMany({
    where: { userId, score: { gte: MIN_SCORE }, job: { closedAt: null, firstSeenAt: { gt: since } } },
    orderBy: [{ score: "desc" }, { similarity: "desc" }],
    take: 50,
    select: { score: true, job: { select: { id: true, title: true, companyName: true, locationText: true } } },
  });
  const now = new Date();
  if (fresh.length === 0) {
    await prisma.jobPreferences.update({ where: { userId }, data: { alertsSentAt: now } });
    return "nothing_new";
  }

  // Free sees scores only for its top matches overall (as on the site).
  const freeTop = isPro
    ? null
    : new Set(
        (
          await prisma.jobMatch.findMany({
            where: { userId, job: { closedAt: null } },
            orderBy: [{ score: "desc" }, { similarity: "desc" }],
            take: FREE_ALERT_JOBS,
            select: { jobId: true },
          })
        ).map((m) => m.jobId),
      );
  const shown = fresh.slice(0, isPro ? PRO_ALERT_JOBS : FREE_ALERT_JOBS);
  const base = env.FRONTEND_URL;
  const email = jobAlertEmail({
    firstName: user.firstName,
    jobs: shown.map((m) => ({
      title: m.job.title,
      company: m.job.companyName,
      location: shortLocation(m.job.locationText),
      score: !freeTop || freeTop.has(m.job.id) ? m.score : null,
      url: `${base}/jobs/${m.job.id}`,
    })),
    moreCount: fresh.length - shown.length,
    showUpgrade: !isPro,
    matchesUrl: `${base}/dashboard/jobs`,
    upgradeUrl: `${base}/dashboard/upgrade`,
    settingsUrl: `${base}/dashboard/jobs?preferences=1`,
    unsubscribeUrl: `${unsubscribeUrl(userId)}&list=jobs`,
  });
  const result = await sendEmail({
    kind: "job_alert",
    userId,
    to: user.email,
    ...email,
    headers: { "List-Unsubscribe": `<${unsubscribeUrl(userId)}&list=jobs>` },
  });
  if (result.status === "failed") return "failed";
  await prisma.jobPreferences.update({ where: { userId }, data: { alertsSentAt: now } });
  return "sent";
}

/** One pass: the users whose alert is due, oldest first. */
export async function runJobAlerts(limit = USERS_PER_TICK): Promise<Record<AlertOutcome, number>> {
  const candidates = await prisma.jobPreferences.findMany({
    where: { alertFrequency: { not: "off" }, profileHash: { not: null } },
    orderBy: { alertsSentAt: { sort: "asc", nulls: "first" } },
    take: limit * 4,
    select: { userId: true, alertFrequency: true, alertsSentAt: true, createdAt: true },
  });
  const counts: Record<AlertOutcome, number> = { sent: 0, nothing_new: 0, skipped: 0, failed: 0 };
  let handled = 0;
  for (const c of candidates) {
    if (handled >= limit) break;
    // Daily is checked as chosen here; sendJobAlert applies the plan rule, and
    // a Free user who chose daily is simply re-checked until a week has passed.
    if (!isAlertDue(c.alertFrequency === "daily" ? "daily" : "weekly", c.alertsSentAt, c.createdAt)) continue;
    if (c.alertFrequency === "daily" && c.alertsSentAt) {
      const access = await resolveAccess(c.userId);
      if (!access?.isPaid && !isAlertDue("weekly", c.alertsSentAt, c.createdAt)) continue;
    }
    handled++;
    try {
      const outcome = await sendJobAlert(c.userId);
      counts[outcome]++;
      if (outcome === "sent") await sleep(SEND_INTERVAL_MS);
    } catch (err) {
      counts.failed++;
      console.warn("[jobs] alert failed", c.userId, err instanceof Error ? err.message : err);
    }
  }
  return counts;
}

let running = false;

/** Background alerts (server.ts), when JOB_ALERTS_ENABLED. */
export function startJobAlerts() {
  if (!env.JOB_ALERTS_ENABLED) return;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const counts = await runJobAlerts();
      if (counts.sent || counts.failed) console.log(`[jobs] alerts: ${counts.sent} sent, ${counts.nothing_new} nothing new, ${counts.failed} failed`);
    } catch (err) {
      console.error("[jobs] alerts run failed", err);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void run(), FIRST_TICK_DELAY_MS).unref();
  setInterval(() => void run(), TICK_INTERVAL_MS).unref();
}
