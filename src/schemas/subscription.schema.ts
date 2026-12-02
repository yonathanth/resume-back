import { z } from "zod";
import { BILLING_PERIODS, SOLD_TIERS } from "../services/billing/plans";

// `provider` and the old `plan` (= billing period) are still accepted so an
// older client keeps working: a bare `plan` now means Pro (Plus is retired and
// refused), and "polar" (the retired provider) means Dodo. Chapa is no longer offered in the app, but
// its backend path is kept for existing links.
export const checkoutSchema = z
  .object({
    provider: z.enum(["dodo", "polar", "chapa"]).default("dodo"),
    tier: z.enum(SOLD_TIERS, { message: "That plan isn't sold any more" }).default("pro"),
    period: z.enum(BILLING_PERIODS).optional(),
    plan: z.enum(BILLING_PERIODS).optional(),
  })
  .transform(({ plan, period, ...rest }) => ({ ...rest, period: period ?? plan ?? "monthly" }));

export type CheckoutInput = z.infer<typeof checkoutSchema>;

export const changePlanSchema = z
  .object({
    tier: z.enum(SOLD_TIERS, { message: "That plan isn't sold any more" }).default("pro"),
    period: z.enum(BILLING_PERIODS).optional(),
    plan: z.enum(BILLING_PERIODS).optional(),
  })
  .transform(({ plan, period, ...rest }) => ({ ...rest, period: period ?? plan ?? "monthly" }));

export const purchaseCheckoutSchema = z.discriminatedUnion("product", [
  // Pro Lifetime (the product keeps its old id, see billing/plans.ts).
  z.object({ product: z.literal("plus_lifetime") }),
  // Retired: unlocking one CV's download. Still parsed so old clients get a clear refusal.
  z.object({ product: z.literal("cv_unlock"), cvDocumentId: z.string().min(1) }),
]);

export type PurchaseCheckoutInput = z.infer<typeof purchaseCheckoutSchema>;
