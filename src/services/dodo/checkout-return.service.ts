import type { User } from "@prisma/client";
import { dodo, dodoErrorMessage } from "./client";
import { fulfillOneTimePayment } from "./payment-fulfillment.service";
import { applySubscriptionSnapshot } from "./subscription-sync.service";

// Back from Dodo's checkout, the browser lands on our return page with the
// subscription / payment ids in the URL. Instead of only waiting for Dodo's
// webhook (which can be slow, and never reaches a local backend), the return
// page asks us to look them up in Dodo's API and apply them now, through the
// exact same writes the webhook makes. Dodo's API is the source of truth: the
// ids from the URL are only used to ask it, and only applied when what Dodo
// returns belongs to the signed-in user. Applying twice (here and the
// webhook) lands on the same result.

export class CheckoutReturnError extends Error {}

type Owned = { customer: { customer_id: string; email?: string | null }; metadata?: Record<string, string | number | boolean> | null };

/** Whether a Dodo subscription or payment is this user's: our checkout's userId, their Dodo customer, or their email. */
export function belongsToUser(user: Pick<User, "id" | "email" | "dodoCustomerId">, item: Owned): boolean {
  if (item.metadata?.userId === user.id) return true;
  if (user.dodoCustomerId && item.customer.customer_id === user.dodoCustomerId) return true;
  const email = item.customer.email?.trim().toLowerCase();
  return Boolean(email && email === user.email.trim().toLowerCase());
}

/**
 * Applies what the checkout bought, read from Dodo: a subscription (the plan
 * and its status) and/or a one-time payment (Pro Lifetime). Returns what was
 * applied; ids that aren't this user's are ignored.
 */
export async function confirmCheckoutReturn(
  user: Pick<User, "id" | "email" | "dodoCustomerId">,
  ids: { subscriptionId?: string; paymentId?: string },
): Promise<{ subscription: string | null; payment: boolean }> {
  const result = { subscription: null as string | null, payment: false };
  try {
    if (ids.subscriptionId) {
      const sub = await dodo().subscriptions.retrieve(ids.subscriptionId);
      if (belongsToUser(user, sub) && (await applySubscriptionSnapshot(sub)) === user.id) result.subscription = sub.status;
    }
    // A subscription's first payment is applied through the subscription above; only one-time payments need this.
    if (ids.paymentId && !ids.subscriptionId) {
      const payment = await dodo().payments.retrieve(ids.paymentId);
      if (payment.status === "succeeded" && belongsToUser(user, payment)) result.payment = (await fulfillOneTimePayment(payment)) === user.id;
    }
  } catch (err) {
    throw new CheckoutReturnError(dodoErrorMessage(err, "Could not read the checkout from Dodo"));
  }
  return result;
}
