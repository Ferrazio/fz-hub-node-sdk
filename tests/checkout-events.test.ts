import { describe, expect, test } from 'bun:test';
import { CHECKOUT_EVENT_TYPES, isCheckoutEvent, isCheckoutEventType, type WebhookEvent } from '../src/index.js';

const base = { eventId: '1', deliveryId: 'd1', timestamp: 0, keyId: 'k' };
const event = (type: string | undefined, payload: unknown): WebhookEvent<unknown> => ({ ...base, type, payload });

describe('checkout events', () => {
  test('the list matches the events the checkout service emits', () => {
    expect([...CHECKOUT_EVENT_TYPES]).toEqual([
      'checkout.basket.created',
      'checkout.basket.submitted',
      'checkout.basket.revoked',
      'checkout.basket.expired',
      'checkout.basket.abandoned',
      'checkout.sale.projected',
    ]);
  });

  test('recognizes only checkout types', () => {
    expect(isCheckoutEventType('checkout.basket.submitted')).toBe(true);
    expect(isCheckoutEventType('pay.pix.received')).toBe(false);
    expect(isCheckoutEventType('checkout.basket.paid')).toBe(false);
    expect(isCheckoutEventType(undefined)).toBe(false);
  });

  test('narrows a verified event with a numeric checkout_id', () => {
    const e = event('checkout.basket.submitted', { checkout_id: '7391', items_total: '10.00' });
    expect(isCheckoutEvent(e)).toBe(true);
    if (isCheckoutEvent(e)) expect(e.payload.checkout_id).toBe('7391');
  });

  test('refuses bodies without a usable checkout_id', () => {
    expect(isCheckoutEvent(event('checkout.basket.submitted', undefined))).toBe(false);
    expect(isCheckoutEvent(event('checkout.basket.submitted', [1]))).toBe(false);
    expect(isCheckoutEvent(event('checkout.basket.submitted', { checkout_id: 7391 }))).toBe(false);
    expect(isCheckoutEvent(event('checkout.basket.submitted', { checkout_id: '../x' }))).toBe(false);
    expect(isCheckoutEvent(event('pay.pix.received', { checkout_id: '1' }))).toBe(false);
  });
});
