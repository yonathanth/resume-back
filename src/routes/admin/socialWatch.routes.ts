import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../../db/client";
import { requirePermission } from "../../middleware/auth.middleware";
import { sendError } from "../../utils/http-error";
import { createRateLimiter } from "../../utils/rate-limit";
import {
  DEFAULT_CONFIG,
  loadSocialWatch,
  saveConfig,
  saveSecrets,
  socialWatchConfigSchema,
  type SocialWatchSecrets,
} from "../../services/socialWatch/config";
import { InstagramApiError, normalizeInstagramHandle, resolveInstagramAccount } from "../../services/socialWatch/instagram";
import { checkAccount, clearInstagramPause, socialWatchStatus } from "../../services/socialWatch/runner";
import { TelegramError, describeChat, sendTelegram } from "../../services/socialWatch/telegram";
import { SOCIAL_PLATFORMS } from "../../services/socialWatch/types";
import { normalizeYoutubeHandle, resolveChannelId } from "../../services/socialWatch/youtube";
import { audit, parseOr400, sendRateLimited, uuidParam } from "./helpers";

// Social watch: Telegram alerts when watched YouTube channels and Instagram
// accounts post. Settings, the watch list and the tokens are all managed here.
// Tokens are write-only: the API says whether one is set, never what it is,
// and they never go into the audit log.

const testLimiter = createRateLimiter("social-watch-test", [{ ms: 60 * 60 * 1000, max: 20 }]);
const checkLimiter = createRateLimiter("social-watch-check", [{ ms: 60 * 1000, max: 10 }]);

// A Telegram bot token: "<digits>:<35 chars>".
const botToken = z.string().trim().regex(/^\d{5,15}:[A-Za-z0-9_-]{30,50}$/, "That doesn't look like a Telegram bot token (from @BotFather)");

const secretsBody = z.object({
  // A string sets it, null clears it, missing leaves it alone.
  telegramBotToken: botToken.nullable().optional(),
  instagramAccessToken: z.string().trim().min(50, "That token looks too short").max(1000).nullable().optional(),
});

const addBody = z.object({ platform: z.enum(SOCIAL_PLATFORMS), handle: z.string().trim().min(1).max(200) });
const patchBody = z.object({ active: z.boolean() });

function telegramErrorText(err: unknown) {
  if (err instanceof TelegramError) {
    if (/chat not found/i.test(err.message)) return "Telegram can't find that chat. Add the bot to the channel as an admin and check the ID.";
    if (/unauthorized/i.test(err.message)) return "Telegram rejected the bot token. Paste it again from @BotFather.";
    if (/not enough rights|need administrator/i.test(err.message)) return "The bot isn't allowed to post there. Make it an admin of the channel with permission to post.";
    return `Telegram: ${err.message}`;
  }
  return err instanceof Error ? err.message : "Telegram request failed";
}

export async function adminSocialWatchRoutes(app: FastifyInstance) {
  app.get("/api/v1/admin/social-watch", { preHandler: requirePermission("overview:read") }, async (_request, reply) => {
    const { config, secrets, secretsUnreadable } = await loadSocialWatch();
    const dayAgo = new Date(Date.now() - 86_400_000);
    const [accounts, postCounts, recent, alertsToday] = await Promise.all([
      prisma.socialWatchAccount.findMany({ orderBy: [{ platform: "asc" }, { createdAt: "asc" }] }),
      prisma.socialWatchPost.groupBy({ by: ["accountId"], where: { alertedAt: { not: null } }, _count: { _all: true } }),
      prisma.socialWatchPost.findMany({
        where: { OR: [{ alertedAt: { not: null } }, { hotAlertedAt: { not: null } }] },
        orderBy: { firstSeenAt: "desc" },
        take: 30,
        include: { account: { select: { handle: true, displayName: true } } },
      }),
      prisma.socialWatchPost.count({ where: { OR: [{ alertedAt: { gte: dayAgo } }, { hotAlertedAt: { gte: dayAgo } }] } }),
    ]);
    const alertsBy = new Map(postCounts.map((c) => [c.accountId, c._count._all]));
    return reply.send({
      data: {
        config,
        defaults: DEFAULT_CONFIG,
        secrets: {
          telegramBotToken: Boolean(secrets.telegramBotToken),
          instagramAccessToken: Boolean(secrets.instagramAccessToken),
          instagramUsername: secrets.instagramUsername ?? null,
          unreadable: secretsUnreadable,
        },
        status: { ...socialWatchStatus, alertsToday },
        accounts: accounts.map((a) => ({
          id: a.id,
          platform: a.platform,
          handle: a.handle,
          displayName: a.displayName,
          active: a.active,
          seeded: a.seeded,
          lastCheckedAt: a.lastCheckedAt,
          lastSuccessAt: a.lastSuccessAt,
          lastPostAt: a.lastPostAt,
          lastError: a.lastError,
          alerts: alertsBy.get(a.id) ?? 0,
        })),
        recent: recent.map((p) => ({
          id: p.id,
          platform: p.platform,
          account: p.account.displayName ?? p.account.handle,
          title: p.title,
          url: p.url,
          kind: p.kind,
          publishedAt: p.publishedAt,
          views: p.views,
          likes: p.likes,
          comments: p.comments,
          alertedAt: p.alertedAt,
          hotAlertedAt: p.hotAlertedAt,
        })),
      },
      error: null,
    });
  });

  app.put("/api/v1/admin/social-watch/config", { preHandler: requirePermission("settings:write") }, async (request, reply) => {
    const body = parseOr400(socialWatchConfigSchema, request.body, reply);
    if (!body) return;
    const { config: before, secrets } = await loadSocialWatch();
    if (body.enabled && (!secrets.telegramBotToken || !body.telegramChatId)) {
      return sendError(reply, 400, "TELEGRAM_NOT_SET", "Add the Telegram bot token and channel before turning alerts on.");
    }
    await saveConfig(body, request.admin.id);
    await audit(request, { action: "social_watch.config", targetType: "setting", targetId: "socialWatch", metadata: { before, after: body } });
    return reply.send({ data: { config: body }, error: null });
  });

  app.put("/api/v1/admin/social-watch/secrets", { preHandler: requirePermission("settings:write") }, async (request, reply) => {
    const body = parseOr400(secretsBody, request.body, reply);
    if (!body) return;
    const { secrets: current, secretsUnreadable } = await loadSocialWatch();
    const next: SocialWatchSecrets = secretsUnreadable ? {} : { ...current };
    const changed: string[] = [];

    if (body.telegramBotToken !== undefined) {
      if (body.telegramBotToken === null) delete next.telegramBotToken;
      else next.telegramBotToken = body.telegramBotToken;
      changed.push(body.telegramBotToken === null ? "telegramBotToken cleared" : "telegramBotToken set");
    }
    if (body.instagramAccessToken !== undefined) {
      if (body.instagramAccessToken === null) {
        delete next.instagramAccessToken;
        delete next.instagramUserId;
        delete next.instagramUsername;
        changed.push("instagramAccessToken cleared");
      } else {
        // Find which Instagram account the token reads through: also proves it works.
        try {
          const ig = await resolveInstagramAccount(body.instagramAccessToken);
          next.instagramAccessToken = body.instagramAccessToken;
          next.instagramUserId = ig.id;
          next.instagramUsername = ig.username;
          changed.push(`instagramAccessToken set (@${ig.username})`);
          clearInstagramPause();
        } catch (err) {
          const msg = err instanceof InstagramApiError ? err.message : "Couldn't reach Instagram to check the token.";
          return sendError(reply, 400, "INSTAGRAM_TOKEN_INVALID", msg);
        }
      }
    }
    if (!changed.length) return sendError(reply, 400, "NOTHING_TO_CHANGE", "Nothing to change.");

    await saveSecrets(next, request.admin.id);
    // Only which secrets changed: never their values.
    await audit(request, { action: "social_watch.secrets", targetType: "setting", targetId: "socialWatchSecrets", summary: changed.join(", ") });
    return reply.send({
      data: { telegramBotToken: Boolean(next.telegramBotToken), instagramAccessToken: Boolean(next.instagramAccessToken), instagramUsername: next.instagramUsername ?? null },
      error: null,
    });
  });

  // Sends a test message with the saved token to a chat (the saved one, or one being tried out).
  app.post("/api/v1/admin/social-watch/test-telegram", { preHandler: requirePermission("settings:write") }, async (request, reply) => {
    const body = parseOr400(z.object({ chatId: socialWatchConfigSchema.shape.telegramChatId.optional() }), request.body, reply);
    if (!body) return;
    const limit = await testLimiter.take([`admin:${request.admin.id}`]);
    if (!limit.ok) return sendRateLimited(reply, limit.retryAfterSeconds);
    const { config, secrets } = await loadSocialWatch();
    const chatId = body.chatId || config.telegramChatId;
    if (!secrets.telegramBotToken) return sendError(reply, 400, "TELEGRAM_NOT_SET", "Save the bot token first.");
    if (!chatId) return sendError(reply, 400, "TELEGRAM_NOT_SET", "Enter the channel first.");
    try {
      const chat = await describeChat(secrets.telegramBotToken, chatId);
      await sendTelegram(secrets.telegramBotToken, chatId, "✅ <b>GoMoxie Social watch</b> is connected. Alerts will arrive here.", false);
      return reply.send({ data: { chatTitle: chat.title, chatId: String(chat.id) }, error: null });
    } catch (err) {
      return sendError(reply, 400, "TELEGRAM_FAILED", telegramErrorText(err));
    }
  });

  app.post("/api/v1/admin/social-watch/accounts", { preHandler: requirePermission("settings:write") }, async (request, reply) => {
    const body = parseOr400(addBody, request.body, reply);
    if (!body) return;
    const handle = body.platform === "youtube" ? normalizeYoutubeHandle(body.handle) : normalizeInstagramHandle(body.handle);
    if (!handle) {
      return sendError(
        reply,
        400,
        "INVALID_HANDLE",
        body.platform === "youtube" ? "Use the channel's @handle or its link." : "Use the Instagram username or profile link.",
      );
    }
    if (await prisma.socialWatchAccount.findUnique({ where: { platform_handle: { platform: body.platform, handle } } })) {
      return sendError(reply, 409, "ALREADY_WATCHED", `${handle} is already on the list.`);
    }
    let externalId: string | null = null;
    if (body.platform === "youtube") {
      try {
        externalId = await resolveChannelId(handle);
      } catch (err) {
        return sendError(reply, 400, "CHANNEL_NOT_FOUND", err instanceof Error ? err.message : "Channel not found.");
      }
    }
    const account = await prisma.socialWatchAccount.create({ data: { platform: body.platform, handle, externalId } });
    await audit(request, { action: "social_watch.account.add", targetType: "social_watch_account", targetId: account.id, summary: `${body.platform} ${handle}` });
    // First check straight away: stores its existing posts (no alerts) and shows any problem now.
    const check = await checkAccount({ ...account, lastCheckedAt: new Date() });
    return reply.send({ data: { id: account.id, handle, check }, error: null });
  });

  app.patch("/api/v1/admin/social-watch/accounts/:id", { preHandler: requirePermission("settings:write") }, async (request, reply) => {
    const params = parseOr400(uuidParam, request.params, reply);
    const body = params && parseOr400(patchBody, request.body, reply);
    if (!params || !body) return;
    const account = await prisma.socialWatchAccount.findUnique({ where: { id: params.id } });
    if (!account) return sendError(reply, 404, "NOT_FOUND", "Account not found.");
    await prisma.socialWatchAccount.update({ where: { id: account.id }, data: { active: body.active } });
    await audit(request, { action: body.active ? "social_watch.account.on" : "social_watch.account.off", targetType: "social_watch_account", targetId: account.id, summary: account.handle });
    return reply.send({ data: { active: body.active }, error: null });
  });

  app.delete("/api/v1/admin/social-watch/accounts/:id", { preHandler: requirePermission("settings:write") }, async (request, reply) => {
    const params = parseOr400(uuidParam, request.params, reply);
    if (!params) return;
    const account = await prisma.socialWatchAccount.findUnique({ where: { id: params.id } });
    if (!account) return sendError(reply, 404, "NOT_FOUND", "Account not found.");
    await prisma.socialWatchAccount.delete({ where: { id: account.id } });
    await audit(request, { action: "social_watch.account.remove", targetType: "social_watch_account", targetId: account.id, summary: `${account.platform} ${account.handle}` });
    return reply.send({ data: { ok: true }, error: null });
  });

  app.post("/api/v1/admin/social-watch/accounts/:id/check", { preHandler: requirePermission("settings:write") }, async (request, reply) => {
    const params = parseOr400(uuidParam, request.params, reply);
    if (!params) return;
    const limit = await checkLimiter.take([`admin:${request.admin.id}`]);
    if (!limit.ok) return sendRateLimited(reply, limit.retryAfterSeconds);
    const account = await prisma.socialWatchAccount.findUnique({ where: { id: params.id } });
    if (!account) return sendError(reply, 404, "NOT_FOUND", "Account not found.");
    if (account.platform === "instagram") clearInstagramPause();
    await prisma.socialWatchAccount.update({ where: { id: account.id }, data: { lastCheckedAt: new Date() } });
    return reply.send({ data: await checkAccount(account), error: null });
  });
}
