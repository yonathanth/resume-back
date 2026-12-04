import { env } from "../config/env";
import { dodo } from "../services/dodo/client";
import { BILLING_PERIODS, SOLD_TIERS, getSubscriptionPlan } from "../services/billing/plans";

// Makes the Dodo products' prices match SUBSCRIPTION_PRICES (services/billing/plans.ts),
// the prices the site shows. Dodo charges what its product says, so after
// changing a price in code, run this so checkout charges the same.
//
//   npm run dodo:sync-prices            -> shows what would change
//   npm run dodo:sync-prices -- --apply -> changes it
//
// Only the sold tiers' subscription products. A price change applies to new
// checkouts; Dodo keeps existing subscriptions on the price they started with.

async function main() {
  const apply = process.argv.includes("--apply");
  console.log(`Dodo environment: ${env.DODO_PAYMENTS_ENVIRONMENT}${apply ? "" : " (dry run: add --apply to change prices)"}`);

  let changes = 0;
  for (const tier of SOLD_TIERS) {
    for (const period of BILLING_PERIODS) {
      const plan = getSubscriptionPlan(tier, period);
      if (!plan.productId) {
        console.log(`- ${plan.label}: no Dodo product id in .env, skipped`);
        continue;
      }
      const product = await dodo().products.retrieve(plan.productId);
      const price = product.price;
      if (price.type !== "recurring_price") {
        console.log(`- ${plan.label}: product ${plan.productId} isn't a subscription price (${price.type}), skipped`);
        continue;
      }
      const target = Math.round(plan.price * 100);
      if (price.price === target) {
        console.log(`- ${plan.label}: ${price.currency} ${(price.price / 100).toFixed(2)}, already right`);
        continue;
      }
      changes++;
      console.log(`- ${plan.label}: ${price.currency} ${(price.price / 100).toFixed(2)} -> ${(target / 100).toFixed(2)}${apply ? "" : " (would change)"}`);
      if (!apply) continue;
      // The price object is replaced whole: keep its billing interval, currency and the rest.
      await dodo().products.update(plan.productId, { price: { ...price, price: target } });
      const after = await dodo().products.retrieve(plan.productId);
      if (after.price.type !== "recurring_price" || after.price.price !== target) {
        throw new Error(`${plan.label}: Dodo doesn't show the new price after the update`);
      }
      console.log(`  updated and checked`);
    }
  }
  console.log(changes === 0 ? "All prices already match." : apply ? `Updated ${changes} price(s).` : `${changes} price(s) would change.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
