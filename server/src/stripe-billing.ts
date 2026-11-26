import Stripe from "stripe";

type Env = Record<string, string | undefined>;

export type StripeBilling = {
  client: Stripe;
  priceId: string;
  portalId: string;
  webhookSecret: string;
};

export function configureStripe(env: Env): StripeBilling | null {
  const { STRIPE_SECRET_KEY: key, STRIPE_PRICE_ID: priceId, STRIPE_PORTAL_CONFIGURATION_ID: portalId, STRIPE_WEBHOOK_SECRET: webhookSecret } = env;
  if (!key && !priceId && !portalId && !webhookSecret) return null;
  if (!key?.startsWith("sk_test_") || !priceId?.startsWith("price_") ||
    !portalId?.startsWith("bpc_") || !webhookSecret?.startsWith("whsec_")) {
    throw new Error("Stripe requiere clave de prueba sk_test_, Price mensual, configuración de portal y secreto de webhook.");
  }
  return { client: new Stripe(key, { timeout: 8000, maxNetworkRetries: 1 }), priceId, portalId, webhookSecret };
}

export function isMonthlyPlan(price: Stripe.Price) {
  return !price.livemode && price.active && price.type === "recurring" && price.recurring?.interval === "month" &&
    price.recurring.interval_count === 1 && price.recurring.usage_type === "licensed" && price.billing_scheme === "per_unit" &&
    price.unit_amount !== null && price.unit_amount > 0;
}

export function isOpenSubscription(status: Stripe.Subscription.Status) {
  return status !== "canceled" && status !== "incomplete_expired";
}

export async function getCustomerSubscriptions(billing: StripeBilling, customer: string) {
  let anyOpen = false;
  let latestMatching: Stripe.Subscription | undefined;
  for await (const subscription of billing.client.subscriptions.list({ customer, status: "all", limit: 50 })) {
    const open = isOpenSubscription(subscription.status);
    anyOpen ||= open;
    if (subscription.items.data.some((item) => item.price.id === billing.priceId)) {
      if (open) return { anyOpen, subscription };
      latestMatching ??= subscription;
    }
  }
  return { anyOpen, subscription: latestMatching };
}

export function billingReturn(origin: string, company: string, flow: "checkout" | "portal" | "abandoned") {
  const url = new URL("/", origin);
  url.searchParams.set("company", company);
  url.searchParams.set("billing", flow);
  return url.href;
}
