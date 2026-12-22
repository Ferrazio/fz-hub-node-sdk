import { describe, expect, test } from 'bun:test';

import {
  signCheckoutReturn,
  signCheckoutWebhook,
  verifyCheckoutReturn,
  verifyCheckoutWebhook,
  WebhookVerificationError,
} from '../src/index';

const RS = 'rs_test';
const WH = 'whsec_test';
const body = JSON.stringify({
  id: 'evt_1',
  type: 'checkout.paid',
  created_at: '2026-12-11T12:00:00+00:00',
  livemode: true,
  data: { checkout_id: '123', status: 'paid' },
});

async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    expect(e).toBeInstanceOf(WebhookVerificationError);
    return (e as WebhookVerificationError).reason;
  }
}

describe('signed return (ADR-0391 D4)', () => {
  test('matches an independent HMAC-SHA256 vector', async () => {
    expect(await signCheckoutReturn(RS, '123', 'paid', 1000)).toBe('1a2594fbd9fd67835afc4bfccd072ec4db7c39a615822107d021b84194002dc6');
  });

  test('accepts a fresh signed URL', async () => {
    const sig = await signCheckoutReturn(RS, '123', 'paid', 1000);
    const url = `https://loja.exemplo.com/obrigado?pedido=9&fz_checkout_id=123&fz_status=paid&fz_ts=1000&fz_sig=${sig}`;
    expect(await verifyCheckoutReturn({ url, secret: RS, now: 1100 })).toEqual({ checkoutId: '123', status: 'paid', timestamp: 1000 });
  });

  test('refuses a forged status, an unsigned URL, an old one and a wrong secret', async () => {
    const sig = await signCheckoutReturn(RS, '123', 'canceled', 1000);
    expect(await reason(verifyCheckoutReturn({ url: `fz_checkout_id=123&fz_status=paid&fz_ts=1000&fz_sig=${sig}`, secret: RS, now: 1000 }))).toBe('invalid_signature');
    expect(await reason(verifyCheckoutReturn({ url: 'fz_checkout_id=123&fz_status=paid&fz_ts=1000', secret: RS, now: 1000 }))).toBe('missing_headers');
    expect(await reason(verifyCheckoutReturn({ url: `fz_checkout_id=123&fz_status=canceled&fz_ts=1000&fz_sig=${sig}`, secret: RS, now: 1301 }))).toBe('timestamp_out_of_tolerance');
    expect(await reason(verifyCheckoutReturn({ url: `fz_checkout_id=123&fz_status=canceled&fz_ts=1000&fz_sig=${sig}`, secret: 'rs_other', now: 1000 }))).toBe('invalid_signature');
  });
});

describe('return URL shapes', () => {
  test('req.url (path and query), a bare query and an absolute URL all verify', async () => {
    const sig = await signCheckoutReturn(RS, '123', 'paid', 1000);
    const query = `fz_checkout_id=123&fz_status=paid&fz_ts=1000&fz_sig=${sig}`;
    for (const url of [`/pedido/42?${query}`, `/ok?pedido=9&${query}#topo`, `?${query}`, query, `https://loja.exemplo.com/p?${query}`]) {
      expect(await verifyCheckoutReturn({ url, secret: RS, now: 1100 })).toEqual({ checkoutId: '123', status: 'paid', timestamp: 1000 });
    }
    expect(await reason(verifyCheckoutReturn({ url: '/pedido/42', secret: RS, now: 1100 }))).toBe('missing_headers');
  });
});

describe('direct checkout webhook (ADR-0391 D5)', () => {
  test('takes the body as bytes and the header as an array, as Node hands them', async () => {
    const signature = await signCheckoutWebhook(WH, body, 1000);
    const event = await verifyCheckoutWebhook({ body: new TextEncoder().encode(body), signature: [signature], secret: WH, now: 1010 });
    expect(event.data.checkout_id).toBe('123');
  });

  test('matches an independent HMAC-SHA256 vector', async () => {
    expect(await signCheckoutWebhook(WH, '{"id":"evt_1"}', 1000)).toBe('t=1000,v1=387e46d34ab34bb0f3624adcaa371a0332240720155daad95713dfea27253ccd');
  });

  test('returns the event of a valid signature', async () => {
    const signature = await signCheckoutWebhook(WH, body, 1000);
    const event = await verifyCheckoutWebhook({ body, signature, secret: WH, now: 1010 });
    expect(event.type).toBe('checkout.paid');
    expect(event.data.checkout_id).toBe('123');
  });

  test('refuses a changed body, a missing header, an old timestamp and a foreign event', async () => {
    const signature = await signCheckoutWebhook(WH, body, 1000);
    expect(await reason(verifyCheckoutWebhook({ body: body.replace('paid', 'open'), signature, secret: WH, now: 1000 }))).toBe('invalid_signature');
    expect(await reason(verifyCheckoutWebhook({ body, signature: undefined, secret: WH, now: 1000 }))).toBe('missing_headers');
    expect(await reason(verifyCheckoutWebhook({ body, signature, secret: WH, now: 2000 }))).toBe('timestamp_out_of_tolerance');
    const other = '{"id":"evt_2","type":"pay.paid","data":{"checkout_id":"1"}}';
    expect(await reason(verifyCheckoutWebhook({ body: other, signature: await signCheckoutWebhook(WH, other, 1000), secret: WH, now: 1000 }))).toBe('invalid_payload');
  });
});
