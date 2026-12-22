import type { WebhookEvent } from './webhooks.js';

/**
 * Event types the checkout service emits about a basket (`fz_checkout`).
 *
 * The webhook reaches you through a Flow rule that forwards the event to your
 * endpoint. Its body is the one that rule writes; by default it carries the
 * variables below.
 *
 * ⚠️ `checkout.basket.submitted` is **not** a payment. It means the buyer
 * chose a method and the instrument (boleto, PIX, card charge) was issued. To
 * release goods, confirm with `fz.checkout.getOne(id)` (the basket says when
 * it became a sale) or wait for `checkout.sale.projected`.
 */
export const CHECKOUT_EVENT_TYPES = [
  'checkout.basket.created',
  'checkout.basket.submitted',
  'checkout.basket.revoked',
  'checkout.basket.expired',
  'checkout.basket.abandoned',
  'checkout.sale.projected',
] as const;

export type CheckoutEventType = (typeof CHECKOUT_EVENT_TYPES)[number];

/**
 * Variables every checkout event carries. Every value is text, as the Flow
 * hydrator sends them. Optional fields come as an empty string, not absent.
 */
export interface CheckoutEventVariables {
  /** Basket id, the same `id` returned by `fz.checkout.create`. Keep it next to your order. */
  checkout_id: string;
  item_count: string;
  /** Total of the items, decimal text (e.g. `"129.90"`). Never parse it as a float to settle money. */
  items_total: string;
  currency: string;
  payer_name: string;
  /** Module that created the basket (e.g. `sales`), empty for a standalone basket. */
  origin_module: string;
  /** Reference in that module, empty for a standalone basket. */
  origin_id: string;
  /** Only in `checkout.basket.created`. */
  checkout_url?: string;
  /** Only in `checkout.basket.created`: comma-separated methods. */
  allowed_methods?: string;
  /** Only in `checkout.basket.created`: RFC 3339, empty when the basket has no deadline. */
  expires_at?: string;
  [extra: string]: unknown;
}

/** A verified webhook whose `type` is a checkout event. */
export type CheckoutWebhookEvent = WebhookEvent<CheckoutEventVariables> & { type: CheckoutEventType };

/** True when `type` is one of {@link CHECKOUT_EVENT_TYPES}. */
export function isCheckoutEventType(type: string | undefined): type is CheckoutEventType {
  return type !== undefined && (CHECKOUT_EVENT_TYPES as readonly string[]).includes(type);
}

/**
 * Narrows a verified webhook to a checkout event. Pass only what
 * `WebhookVerifier.verify` returned: this checks the type and the shape of the
 * body, never the signature.
 */
export function isCheckoutEvent(event: WebhookEvent<unknown>): event is CheckoutWebhookEvent {
  if (!isCheckoutEventType(event.type)) return false;
  const payload = event.payload;
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return false;
  const id = (payload as Record<string, unknown>).checkout_id;
  return typeof id === 'string' && /^\d+$/.test(id);
}
