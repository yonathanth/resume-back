import { describe, expect, it, vi } from "vitest";

// The service imports the Dodo client and the database; only the pure ownership check is tested here.
vi.mock("../../src/services/dodo/client", () => ({ dodo: vi.fn(), dodoErrorMessage: (_e: unknown, f: string) => f }));
vi.mock("../../src/services/dodo/payment-fulfillment.service", () => ({ fulfillOneTimePayment: vi.fn() }));
vi.mock("../../src/services/dodo/subscription-sync.service", () => ({ applySubscriptionSnapshot: vi.fn() }));

const { belongsToUser } = await import("../../src/services/dodo/checkout-return.service");

const user = { id: "u1", email: "Me@Example.com", dodoCustomerId: null as string | null };

describe("checkout return ownership", () => {
  it("accepts our checkout's userId, the user's Dodo customer, or their email", () => {
    expect(belongsToUser(user, { customer: { customer_id: "c9" }, metadata: { userId: "u1" } })).toBe(true);
    expect(belongsToUser({ ...user, dodoCustomerId: "c1" }, { customer: { customer_id: "c1" } })).toBe(true);
    expect(belongsToUser(user, { customer: { customer_id: "c9", email: " me@example.com " } })).toBe(true);
  });

  it("refuses someone else's subscription or payment", () => {
    expect(belongsToUser(user, { customer: { customer_id: "c9", email: "other@example.com" }, metadata: { userId: "u2" } })).toBe(false);
    expect(belongsToUser({ ...user, dodoCustomerId: "c1" }, { customer: { customer_id: "c2" } })).toBe(false);
    expect(belongsToUser(user, { customer: { customer_id: "c9" } })).toBe(false);
  });
});
