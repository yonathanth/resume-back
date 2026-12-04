import { env } from "../../config/env";
import type { FlowKey } from "../settings.service";

// What gomoxie sells. Prices live in Dodo Payments (each plan + billing period
// is its own Dodo product); the copies here are only for display, and must match.
//
//   Free — job browsing, the top matches in full, and one free AI CV of each
//          kind (create, tailor, improve). Pay-per-CV is retired.
//   Pro  — every match and fit analysis, tailored CVs and cover letters, job
//          alerts; "unlimited" within a fair-use cap per period. Sold weekly,
//          monthly, for 3 months, or once as Pro Lifetime.
//   Plus — retired (2026-12): no longer sold. The tier stays so existing
//          grants and subscriptions keep working.

export const PAID_TIERS = ["plus", "pro"] as const;
export type PaidTier = (typeof PAID_TIERS)[number];
export type PlanTier = "free" | PaidTier;

export const BILLING_PERIODS = ["weekly", "monthly", "quarterly"] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];

/** Free < Plus < Pro — a CV locked on one plan is unlocked by a higher one. */
export const TIER_RANK: Record<PlanTier, number> = { free: 0, plus: 1, pro: 2 };

export function isPlanTier(value: string | null | undefined): value is PlanTier {
  return value === "free" || value === "plus" || value === "pro";
}

export const SUBSCRIPTION_PRICES: Record<PaidTier, Record<BillingPeriod, number>> = {
  plus: { weekly: 4, monthly: 8, quarterly: 12 },
  // $8 a week; $28 a month ($7/week); $48 for 3 months ($4/week).
  pro: { weekly: 8, monthly: 28, quarterly: 48 },
};

/** The tiers on sale. Checkout and plan changes only accept these. */
export const SOLD_TIERS = ["pro"] as const;

/** Cover letters Free can write, ever: one, to see what Pro's letters are like. */
export const FREE_COVER_LETTERS = 1;
export function isSoldTier(tier: PaidTier): boolean {
  return (SOLD_TIERS as readonly string[]).includes(tier);
}

const PERIOD_LABEL: Record<BillingPeriod, string> = { weekly: "Weekly", monthly: "Monthly", quarterly: "3 Months" };
const TIER_LABEL: Record<PaidTier, string> = { plus: "Plus", pro: "Pro" };

export interface SubscriptionPlanDefinition {
  tier: PaidTier;
  period: BillingPeriod;
  /** undefined until the real Dodo product id is filled into .env. */
  productId: string | undefined;
  label: string;
  price: number;
}

function subscriptionProductId(tier: PaidTier, period: BillingPeriod): string | undefined {
  const ids: Record<PaidTier, Record<BillingPeriod, string | undefined>> = {
    plus: {
      weekly: env.DODO_PRODUCT_PLUS_WEEKLY_ID,
      monthly: env.DODO_PRODUCT_PLUS_MONTHLY_ID,
      quarterly: env.DODO_PRODUCT_PLUS_QUARTERLY_ID,
    },
    pro: {
      weekly: env.DODO_PRODUCT_PRO_WEEKLY_ID,
      monthly: env.DODO_PRODUCT_PRO_MONTHLY_ID,
      quarterly: env.DODO_PRODUCT_PRO_QUARTERLY_ID,
    },
  };
  return ids[tier][period] || undefined;
}

export function getSubscriptionPlan(tier: PaidTier, period: BillingPeriod): SubscriptionPlanDefinition {
  return {
    tier,
    period,
    productId: subscriptionProductId(tier, period),
    label: `gomoxie ${TIER_LABEL[tier]} ${PERIOD_LABEL[period]}`,
    price: SUBSCRIPTION_PRICES[tier][period],
  };
}

/**
 * Which plan a stored User.dodoProductId is. Null when unset or unknown —
 * an unknown paid product is treated as Plus Monthly by the caller.
 * `legacy` is always false now (the retired single-plan products were
 * Polar-only); it stays in the shape for the status response.
 */
export function findSubscriptionByProductId(
  productId: string | null | undefined
): { tier: PaidTier; period: BillingPeriod; legacy: boolean } | null {
  if (!productId) return null;
  for (const tier of PAID_TIERS) {
    for (const period of BILLING_PERIODS) {
      if (subscriptionProductId(tier, period) === productId) return { tier, period, legacy: false };
    }
  }
  return null;
}

// One-time (non-recurring) products.
//   plus_lifetime — despite the name (kept so stored ids and grants stay
//                   valid), this is now Pro Lifetime: Pro forever, fair use
//                   resetting monthly (a LIFETIME_PLUS grant, which
//                   access.service resolves to Pro).
//   cv_new        — retired: unlocked downloading one new CV.
//   cv_edit       — retired: unlocked downloading one tailored or improved CV.
export const ONE_TIME_PRODUCTS = ["plus_lifetime", "cv_new", "cv_edit"] as const;
export type OneTimeProduct = (typeof ONE_TIME_PRODUCTS)[number];
export const CV_UNLOCK_PRODUCTS = ["cv_new", "cv_edit"] as const;
export type CvUnlockProduct = (typeof CV_UNLOCK_PRODUCTS)[number];

export function isCvUnlockProduct(value: string | null | undefined): value is CvUnlockProduct {
  return value === "cv_new" || value === "cv_edit";
}

/** What unlocking a CV made in this flow costs: a new CV, or a tailored / improved one. */
export function unlockProductFor(flow: FlowKey, fromExisting: boolean): CvUnlockProduct {
  return flow === "create" || !fromExisting ? "cv_new" : "cv_edit";
}

export const ONE_TIME_PRICES: Record<OneTimeProduct, number> = {
  plus_lifetime: 149,
  cv_new: 2.99,
  cv_edit: 1.99,
};

export interface OneTimeProductDefinition {
  product: OneTimeProduct;
  productId: string | undefined;
  label: string;
  price: number;
}

const ONE_TIME_LABEL: Record<OneTimeProduct, string> = {
  plus_lifetime: "gomoxie Pro Lifetime",
  cv_new: "Download one new CV",
  cv_edit: "Download one tailored or improved CV",
};

function oneTimeProductId(product: OneTimeProduct): string | undefined {
  const id =
    product === "plus_lifetime"
      ? env.DODO_PRODUCT_PLUS_LIFETIME_ID
      : product === "cv_new"
        ? env.DODO_PRODUCT_CV_NEW_ID
        : env.DODO_PRODUCT_CV_EDIT_ID;
  return id || undefined;
}

export function getOneTimeProduct(product: OneTimeProduct): OneTimeProductDefinition {
  return { product, productId: oneTimeProductId(product), label: ONE_TIME_LABEL[product], price: ONE_TIME_PRICES[product] };
}

export function findOneTimeProductByProductId(productId: string | null | undefined): OneTimeProductDefinition | null {
  if (!productId) return null;
  const product = ONE_TIME_PRODUCTS.find((p) => oneTimeProductId(p) === productId);
  return product ? getOneTimeProduct(product) : null;
}

export function formatUsd(amount: number): string {
  return `$${amount.toFixed(2).replace(/\.00$/, "")}`;
}
