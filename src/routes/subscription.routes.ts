import type { FastifyInstance } from "fastify";
import type { User } from "@prisma/client";
import { prisma } from "../db/client";
import { requireAuth } from "../middleware/auth.middleware";
import { sendError } from "../utils/http-error";
import { changePlanSchema, checkoutSchema } from "../schemas/subscription.schema";
import { applySubscriptionSnapshot } from "../services/dodo/subscription-sync.service";
import { CheckoutReturnError, confirmCheckoutReturn } from "../services/dodo/checkout-return.service";
import { takeRateLimit } from "../utils/rate-limit";
import { FREE_COVER_LETTERS } from "../services/billing/plans";
import { z } from "zod";
import { createCheckoutUrl, DodoCheckoutError } from "../services/dodo/checkout.service";
import { DodoNotConfiguredError } from "../services/dodo/client";
import { findSubscriptionByProductId, getSubscriptionPlan } from "../services/billing/plans";
import {
  cancelSubscriptionAtPeriodEnd,
  changeSubscriptionProduct,
  getScheduledChange,
  isAllowedPlanChange,
  planChangeTiming,
  previewUpgradeCharge,
  resumeSubscription,
  DodoSubscriptionError,
} from "../services/dodo/subscription.service";
import { initializePaymentForResource } from "../services/payment.service";
import { PaymentProviderError } from "../services/payment";
import { countPayLaterInUse, countUnpaidCvs, hasActiveProAccess, toEntitlementSnapshot } from "../services/entitlement.service";
import { getSettings } from "../services/settings.service";
import { resolveAccess } from "../services/access.service";

// Effective access (billing + admin grants + plan settings — see
// access.service.ts). isPro is true for a granted Pro period too;
// proSource tells the two apart, and the billing fields below only ever
// describe the real subscription.
async function toStatusResponse(user: User) {
  const access = await resolveAccess(user.id);
  if (!access) throw new Error("User disappeared while reading subscription status");
  const entitlement = toEntitlementSnapshot(access);
  // count: the locked CVs they have (shown as "waiting to be paid for"); inUse: slots of the cap taken,
  // which also counts pay-later CVs they deleted in the last 30 days.
  const [settings, unpaidCvs, payLaterInUse] = await Promise.all([
    getSettings(),
    countUnpaidCvs(user.id, access.tier),
    countPayLaterInUse(user.id, access.tier),
  ]);
  // Pro's fair-use cap is enforced but never shown: Pro reads as unlimited.
  const shown = (limit: (typeof access.limits)["create"]) =>
    limit.hidden ? { limit: null, used: limit.used, remaining: null } : { limit: limit.limit, used: limit.used, remaining: limit.remaining };
  return {
    /** "free" | "plus" | "pro" */
    tier: access.tier,
    /** Plus or Pro. */
    isPaid: access.isPaid,
    /** Pro only. */
    isPro: entitlement.isPro,
    freeCreateUsed: entitlement.freeCreateUsed,
    freeTailorUsed: entitlement.freeTailorUsed,
    freeImproveUsed: entitlement.freeImproveUsed,
    // Free's one cover letter (paid plans write as many as they like): still there to use?
    freeCoverLetterLeft: !access.isPaid && user.freeCoverLetterUses < FREE_COVER_LETTERS,
    subscriptionStatus: user.subscriptionStatus,
    subscriptionProvider: user.subscriptionProvider,
    // The plan's billing period ("weekly" | "monthly" | "quarterly" |
    // "lifetime"), what gives it, and when its limits reset.
    plan: access.plan.period,
    planSource: access.plan.source,
    legacyPlan: access.plan.legacy,
    periodEndsAt: access.plan.periodEndsAt,
    hasLifetime: access.hasLifetime,
    currentPeriodEnd: user.subscriptionCurrentPeriodEnd,
    cancelAtPeriodEnd: user.subscriptionCancelAtPeriodEnd,
    // Had a paid subscription before but has no paid plan now — the frontend
    // shows "your plan expired, renew" instead of a first-time upgrade pitch.
    isExpired: !access.isPaid && user.subscriptionProvider !== null,
    proSource: access.proSource,
    proGrantExpiresAt: access.proGrantExpiresAt,
    features: access.features,
    // What each flow may still do on this plan (on Free, each is the shared free pool).
    freeUses: {
      create: shown(access.limits.create),
      tailor: shown(access.limits.tailor),
      improve: shown(access.limits.improve),
    },
    free: access.free,
    // Pay-per-CV: AI CVs still waiting to be paid for, and how many may wait at once.
    unpaidCvs: { count: unpaidCvs, inUse: payLaterInUse, cap: settings.plans.free.unpaidCvCap },
  };
}

export async function subscriptionRoutes(app: FastifyInstance) {
  // Starts a checkout with whichever provider the user picked. Dodo is a
  // real recurring subscription; Chapa (the local-market alternative, since
  // it can't auto-renew) sells a fixed 1-month Pro period per payment — see
  // payment.service.ts's grantChapaProPeriod, applied once the payment is
  // confirmed (webhook or the Chapa return page's re-verify call), not here.
  app.post("/api/v1/subscriptions/checkout", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = checkoutSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid request body");
    }

    const user = await prisma.user.findUnique({ where: { id: request.userId } });
    if (!user) {
      return sendError(reply, 404, "USER_NOT_FOUND", "User not found");
    }

    if (parsed.data.provider === "chapa") {
      try {
        const result = await initializePaymentForResource(user.id, {
          productType: "PRO_SUBSCRIPTION",
          resourceId: user.id,
          customer: {
            email: user.email,
            firstName: user.fullName?.split(" ")[0],
            lastName: user.fullName?.split(" ").slice(1).join(" ") || undefined,
          },
          // Chapa never auto-renews — a SUCCESS payment from a past (now
          // possibly expired) period must never block starting a new one.
          reuseExistingSuccess: false,
        });
        if (!result.checkoutUrl) {
          return sendError(reply, 502, "CHECKOUT_FAILED", "Could not start the checkout. Please try again.");
        }
        return reply.send({ data: { checkoutUrl: result.checkoutUrl, paymentId: result.paymentId }, error: null });
      } catch (err) {
        if (err instanceof PaymentProviderError) {
          request.log.error({ err }, "Chapa Pro checkout initialization failed");
          return sendError(reply, 502, "CHECKOUT_FAILED", "Could not start the checkout. Please try again.");
        }
        throw err;
      }
    }

    // Already subscribed: switching plans goes through /change-plan, never a second subscription.
    if (user.subscriptionProvider === "DODO" && user.dodoSubscriptionId && hasActiveProAccess(user)) {
      return sendError(reply, 409, "ALREADY_SUBSCRIBED", "You already have a subscription. Change your plan instead.");
    }

    const planDef = getSubscriptionPlan(parsed.data.tier, parsed.data.period);
    if (!planDef.productId) {
      return sendError(
        reply,
        503,
        "PLAN_NOT_CONFIGURED",
        `The ${planDef.label} plan isn't available yet. Please try another plan.`
      );
    }

    try {
      const checkoutUrl = await createCheckoutUrl({
        user,
        productId: planDef.productId,
        metadata: { purchaseType: "subscription", tier: planDef.tier, period: planDef.period },
      });
      return reply.send({ data: { checkoutUrl }, error: null });
    } catch (err) {
      if (err instanceof DodoNotConfiguredError) {
        return sendError(reply, 503, "PAYMENTS_NOT_CONFIGURED", "Payments aren't available yet. Please try again later.");
      }
      if (err instanceof DodoCheckoutError) {
        request.log.error({ err }, "Dodo checkout creation failed");
        return sendError(reply, 502, "CHECKOUT_FAILED", "Could not start the checkout. Please try again.");
      }
      throw err;
    }
  });

  // The frontend's sole source of truth for Pro access and free-generation
  // usage — never derive either from client-side state.
  app.get("/api/v1/subscriptions/status", { preHandler: requireAuth }, async (request, reply) => {
    const user = await prisma.user.findUnique({ where: { id: request.userId } });
    if (!user) {
      return sendError(reply, 404, "USER_NOT_FOUND", "User not found");
    }

    return reply.send({ data: await toStatusResponse(user), error: null });
  });

  // Schedules cancellation at the end of the current billing period — the
  // subscription (and its access) stays active until then and Dodo simply
  // won't renew it afterward. Never an immediate stop; refunds are handled
  // separately (see the refund webhook). Dodo-only: a Chapa-granted period
  // has nothing to cancel (it just expires), so it's rejected here.
  app.post("/api/v1/subscriptions/cancel", { preHandler: requireAuth }, async (request, reply) => {
    const user = await prisma.user.findUnique({ where: { id: request.userId } });
    if (!user) {
      return sendError(reply, 404, "USER_NOT_FOUND", "User not found");
    }

    if (user.subscriptionProvider !== "DODO" || !user.dodoSubscriptionId || !hasActiveProAccess(user)) {
      return sendError(reply, 404, "NO_ACTIVE_SUBSCRIPTION", "There is no active subscription to cancel");
    }

    if (user.subscriptionCancelAtPeriodEnd) {
      return reply.send({ data: await toStatusResponse(user), error: null });
    }

    try {
      // Same write the webhook does, so the change shows right away.
      await applySubscriptionSnapshot(await cancelSubscriptionAtPeriodEnd(user.dodoSubscriptionId));
      const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      return reply.send({ data: await toStatusResponse(updated), error: null });
    } catch (err) {
      if (err instanceof DodoNotConfiguredError) {
        return sendError(reply, 503, "PAYMENTS_NOT_CONFIGURED", "Payments aren't available right now. Please try again later.");
      }
      if (err instanceof DodoSubscriptionError) {
        request.log.error({ err }, "Dodo subscription cancellation failed");
        return sendError(reply, 502, "CANCEL_FAILED", "Could not cancel the subscription. Please try again.");
      }
      throw err;
    }
  });

  // Switches an active Dodo subscription to another plan (Plus / Pro) or
  // billing period (weekly / monthly / quarterly). The current plan ends and the new one replaces it on the same
  // subscription — prorated, never a second subscription or a double charge.
  // A Chapa period can't be changed (it's a one-off payment that just
  // expires), so this is Dodo-only like /cancel.
  // What switching to a plan would do, shown before the user confirms:
  // an upgrade is charged now (Dodo's own prorated figure), anything else
  // waits for the renewal and charges the new plan's price then.
  app.post("/api/v1/subscriptions/change-plan/preview", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = changePlanSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid request body");
    }
    const user = await prisma.user.findUnique({ where: { id: request.userId } });
    if (!user) return sendError(reply, 404, "USER_NOT_FOUND", "User not found");
    if (user.subscriptionProvider !== "DODO" || !user.dodoSubscriptionId || !hasActiveProAccess(user)) {
      return sendError(reply, 404, "NO_ACTIVE_SUBSCRIPTION", "There is no active subscription to change");
    }
    const planDef = getSubscriptionPlan(parsed.data.tier, parsed.data.period);
    if (!planDef.productId) {
      return sendError(reply, 503, "PLAN_NOT_CONFIGURED", `The ${planDef.label} plan isn't available yet. Please try another plan.`);
    }
    const currentPlan = findSubscriptionByProductId(user.dodoProductId);
    if (!isAllowedPlanChange({ tier: currentPlan?.tier ?? "plus", period: currentPlan?.period ?? null }, parsed.data, user.subscriptionCancelAtPeriodEnd)) {
      return sendError(reply, 400, "DOWNGRADE_NOT_ALLOWED", "You can only move up to a longer plan. To pay less often, cancel and choose again when your plan ends.");
    }
    const timing = planChangeTiming(currentPlan?.tier ?? "plus", parsed.data.tier);
    try {
      if (timing === "now") {
        const charge = await previewUpgradeCharge(user.dodoSubscriptionId, planDef.productId);
        return reply.send({ data: { timing, chargeNow: charge.amount, currency: charge.currency, effectiveAt: null, renewalPrice: planDef.price }, error: null });
      }
      return reply.send({
        data: { timing, chargeNow: 0, currency: null, effectiveAt: user.subscriptionCurrentPeriodEnd, renewalPrice: planDef.price },
        error: null,
      });
    } catch (err) {
      if (err instanceof DodoNotConfiguredError) {
        return sendError(reply, 503, "PAYMENTS_NOT_CONFIGURED", "Payments aren't available right now. Please try again later.");
      }
      if (err instanceof DodoSubscriptionError) {
        request.log.error({ err }, "Dodo plan change preview failed");
        return sendError(reply, 502, "CHANGE_PLAN_FAILED", "Could not work out the price of this change. Please try again.");
      }
      throw err;
    }
  });

  // The plan change waiting for the next renewal, if any (read from Dodo; shown on the plans page).
  // Back from checkout: apply the subscription / payment the return URL names,
  // read from Dodo's API, without waiting for the webhook (see checkout-return.service).
  const returnBody = z.object({
    subscriptionId: z.string().regex(/^sub_[A-Za-z0-9]+$/).optional(),
    paymentId: z.string().regex(/^pay_[A-Za-z0-9]+$/).optional(),
  });
  app.post("/api/v1/subscriptions/confirm-return", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = returnBody.safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, "VALIDATION_ERROR", "Invalid checkout ids");
    const limited = await takeRateLimit([`checkout-return:${request.userId}`], [{ ms: 60 * 60_000, max: 30 }]);
    if (!limited.ok) return sendError(reply, 429, "RATE_LIMITED", "Please wait a moment and refresh.");
    const user = await prisma.user.findUnique({ where: { id: request.userId } });
    if (!user) return sendError(reply, 404, "USER_NOT_FOUND", "User not found");
    try {
      const applied = await confirmCheckoutReturn(user, parsed.data);
      const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      return reply.send({ data: { applied, status: await toStatusResponse(fresh) }, error: null });
    } catch (err) {
      if (err instanceof DodoNotConfiguredError) return sendError(reply, 503, "PAYMENTS_NOT_CONFIGURED", "Payments aren't available right now.");
      if (err instanceof CheckoutReturnError) {
        request.log.warn({ err }, "Confirming a checkout return from Dodo failed");
        return sendError(reply, 502, "CONFIRM_FAILED", "Couldn't confirm the payment yet. It shows up as soon as Dodo tells us.");
      }
      throw err;
    }
  });

  app.get("/api/v1/subscriptions/scheduled-change", { preHandler: requireAuth }, async (request, reply) => {
    const user = await prisma.user.findUnique({ where: { id: request.userId } });
    if (!user?.dodoSubscriptionId || user.subscriptionProvider !== "DODO" || !hasActiveProAccess(user)) {
      return reply.send({ data: null, error: null });
    }
    try {
      const scheduled = await getScheduledChange(user.dodoSubscriptionId);
      const plan = scheduled ? findSubscriptionByProductId(scheduled.productId) : null;
      return reply.send({ data: scheduled && plan ? { tier: plan.tier, period: plan.period, effectiveAt: scheduled.effectiveAt } : null, error: null });
    } catch (err) {
      if (err instanceof DodoNotConfiguredError || err instanceof DodoSubscriptionError) {
        return reply.send({ data: null, error: null });
      }
      throw err;
    }
  });

  app.post("/api/v1/subscriptions/change-plan", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = changePlanSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid request body");
    }

    const user = await prisma.user.findUnique({ where: { id: request.userId } });
    if (!user) {
      return sendError(reply, 404, "USER_NOT_FOUND", "User not found");
    }

    if (user.subscriptionProvider !== "DODO" || !user.dodoSubscriptionId || !hasActiveProAccess(user)) {
      return sendError(reply, 404, "NO_ACTIVE_SUBSCRIPTION", "There is no active Pro subscription to change");
    }

    const planDef = getSubscriptionPlan(parsed.data.tier, parsed.data.period);
    if (!planDef.productId) {
      return sendError(reply, 503, "PLAN_NOT_CONFIGURED", `The ${planDef.label} plan isn't available yet. Please try another plan.`);
    }
    if (planDef.productId === user.dodoProductId && !user.subscriptionCancelAtPeriodEnd) {
      return reply.send({ data: await toStatusResponse(user), error: null });
    }

    const currentPlan = findSubscriptionByProductId(user.dodoProductId);
    if (!isAllowedPlanChange({ tier: currentPlan?.tier ?? "plus", period: currentPlan?.period ?? null }, parsed.data, user.subscriptionCancelAtPeriodEnd)) {
      return sendError(reply, 400, "DOWNGRADE_NOT_ALLOWED", "You can only move up to a longer plan. To pay less often, cancel and choose again when your plan ends.");
    }
    const timing = planChangeTiming(currentPlan?.tier ?? "plus", parsed.data.tier);
    try {
      const updated = await changeSubscriptionProduct(
        user.dodoSubscriptionId,
        planDef.productId,
        user.subscriptionCancelAtPeriodEnd,
        timing
      );
      // Same write the webhook does, so the plan shows immediately rather
      // than after Dodo's subscription.plan_changed event arrives. (A change
      // scheduled for the renewal leaves the product as it is until then.)
      await applySubscriptionSnapshot(updated);
      const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      const status = await toStatusResponse(fresh);
      return reply.send({
        data: { ...status, planChange: { timing, effectiveAt: timing === "now" ? null : fresh.subscriptionCurrentPeriodEnd } },
        error: null,
      });
    } catch (err) {
      if (err instanceof DodoNotConfiguredError) {
        return sendError(reply, 503, "PAYMENTS_NOT_CONFIGURED", "Payments aren't available right now. Please try again later.");
      }
      if (err instanceof DodoSubscriptionError) {
        request.log.error({ err }, "Dodo subscription plan change failed");
        return sendError(reply, 502, "CHANGE_PLAN_FAILED", "Could not change your plan. Please try again.");
      }
      throw err;
    }
  });

  // Reverses a pending cancel-at-period-end — the subscription goes back to
  // renewing normally at the end of the current period. Dodo-only, same
  // reasoning as /cancel.
  app.post("/api/v1/subscriptions/resume", { preHandler: requireAuth }, async (request, reply) => {
    const user = await prisma.user.findUnique({ where: { id: request.userId } });
    if (!user) {
      return sendError(reply, 404, "USER_NOT_FOUND", "User not found");
    }

    if (user.subscriptionProvider !== "DODO" || !user.dodoSubscriptionId || !hasActiveProAccess(user)) {
      return sendError(reply, 404, "NO_ACTIVE_SUBSCRIPTION", "There is no active subscription to resume");
    }

    if (!user.subscriptionCancelAtPeriodEnd) {
      return reply.send({ data: await toStatusResponse(user), error: null });
    }

    try {
      await applySubscriptionSnapshot(await resumeSubscription(user.dodoSubscriptionId));
      const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      return reply.send({ data: await toStatusResponse(updated), error: null });
    } catch (err) {
      if (err instanceof DodoNotConfiguredError) {
        return sendError(reply, 503, "PAYMENTS_NOT_CONFIGURED", "Payments aren't available right now. Please try again later.");
      }
      if (err instanceof DodoSubscriptionError) {
        request.log.error({ err }, "Dodo subscription resume failed");
        return sendError(reply, 502, "RESUME_FAILED", "Could not resume the subscription. Please try again.");
      }
      throw err;
    }
  });
}
