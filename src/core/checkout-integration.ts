/**
 * Server-side checks of the open checkout integration (ADR-0391): the signed
 * return to the merchant site (D4) and the direct checkout webhook (D5). Both are
 * HMAC-SHA256 in hex over a fixed message, compared in constant time, and both
 * refuse an old timestamp. Run them on the merchant server only: the secrets
 * (`rs_...`, `whsec_...`) never go to a browser.
 */
import { WebhookVerificationError } from './webhooks.js';

/** Five minutes, the window ADR-0391 recommends. */
export const CHECKOUT_SIGNATURE_TOLERANCE_SECONDS = 300;

export const CHECKOUT_WEBHOOK_SIGNATURE_HEADER = 'ferrazio-signature';

export type CheckoutReturnStatus = 'paid' | 'canceled';

export interface CheckoutReturn {
  checkoutId: string;
  status: CheckoutReturnStatus;
  timestamp: number;
}

export type CheckoutDirectEventType =
  | 'checkout.created'
  | 'checkout.submitted'
  | 'checkout.paid'
  | 'checkout.revoked'
  | 'checkout.expired'
  | 'checkout.abandoned';

/** The body of a direct checkout webhook. It carries no personal data: read the basket with the API key. */
export interface CheckoutDirectEvent {
  id: string;
  type: CheckoutDirectEventType;
  created_at: string;
  livemode: boolean;
  data: { checkout_id: string; status: 'open' | 'submitted' | 'paid' | 'revoked' | 'expired' | 'abandoned' };
}

const DIRECT_TYPES: ReadonlySet<string> = new Set<CheckoutDirectEventType>([
  'checkout.created',
  'checkout.submitted',
  'checkout.paid',
  'checkout.revoked',
  'checkout.expired',
  'checkout.abandoned',
]);

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey('raw', encoder.encode(secret) as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(message) as BufferSource));
  return Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant time over the longer input; a length difference still fails. */
function sameText(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function freshTimestamp(raw: string | null | undefined, now: number, tolerance: number): number {
  if (!raw || !/^\d{1,12}$/.test(raw)) throw new WebhookVerificationError('missing_headers', 'missing or malformed timestamp');
  const ts = Number(raw);
  if (Math.abs(now - ts) > tolerance) throw new WebhookVerificationError('timestamp_out_of_tolerance', 'timestamp out of tolerance');
  return ts;
}

export interface VerifyCheckoutReturnInput {
  /** The full return URL the buyer landed on, or its query string / params. */
  url: string | URL | URLSearchParams;
  /** The return secret (`rs_...`) from `POST /v1/checkout/return-secret/rotate`. */
  secret: string;
  toleranceSeconds?: number;
  /** Unix seconds; defaults to now. */
  now?: number;
}

/**
 * Checks `fz_sig` of a return URL. A URL without `fz_sig` is refused: the buyer
 * browser can type any `fz_status`. Even a valid `paid` is a hint for the page;
 * release the order on the webhook or on a server read of the basket.
 */
export async function verifyCheckoutReturn(input: VerifyCheckoutReturnInput): Promise<CheckoutReturn> {
  const params =
    input.url instanceof URLSearchParams
      ? input.url
      : input.url instanceof URL
        ? input.url.searchParams
        : returnParams(input.url);
  const checkoutId = params.get('fz_checkout_id') ?? '';
  const status = params.get('fz_status') ?? '';
  const sig = params.get('fz_sig') ?? '';
  if (!/^\d{1,20}$/.test(checkoutId) || (status !== 'paid' && status !== 'canceled') || !/^[0-9a-f]{64}$/.test(sig)) {
    throw new WebhookVerificationError('missing_headers', 'missing or malformed fz_* parameters');
  }
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const timestamp = freshTimestamp(params.get('fz_ts'), now, input.toleranceSeconds ?? CHECKOUT_SIGNATURE_TOLERANCE_SECONDS);
  const expected = await hmacHex(input.secret, `${checkoutId}.${status}.${timestamp}`);
  if (!sameText(expected, sig)) throw new WebhookVerificationError('invalid_signature', 'fz_sig does not match');
  return { checkoutId, status, timestamp };
}

/**
 * Query of a return URL given as text: absolute (`https://...`), a path with its
 * query (`/pedido/42?fz_...`, what `req.url` holds in Node and Express) or the
 * query alone (`?fz_...` or `fz_...`).
 */
function returnParams(url: string): URLSearchParams {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return new URL(url).searchParams;
  const at = url.indexOf('?');
  if (at >= 0) return new URLSearchParams(url.slice(at + 1).split('#', 1)[0]);
  // No `?`: either the bare query or a path without one.
  return url.includes('=') ? new URLSearchParams(url) : new URLSearchParams();
}

export interface VerifyCheckoutWebhookInput {
  /** The raw body, byte for byte as received (text or bytes). Never a re-serialized object. */
  body: string | Uint8Array;
  /** The `Ferrazio-Signature` header value; Node's `req.headers` may hand it as an array. */
  signature: string | readonly string[] | null | undefined;
  /** The endpoint secret (`whsec_...`) shown once at creation. */
  secret: string;
  toleranceSeconds?: number;
  now?: number;
}

/** Checks `Ferrazio-Signature: t=<unix>,v1=<hex>` and returns the parsed event. */
export async function verifyCheckoutWebhook(input: VerifyCheckoutWebhookInput): Promise<CheckoutDirectEvent> {
  const body = typeof input.body === 'string' ? input.body : new TextDecoder().decode(input.body);
  const header = typeof input.signature === 'string' ? input.signature : (input.signature ?? []).join(',');
  const parts = new Map<string, string[]>();
  for (const piece of header.split(',')) {
    const at = piece.indexOf('=');
    if (at <= 0) continue;
    const k = piece.slice(0, at).trim();
    parts.set(k, [...(parts.get(k) ?? []), piece.slice(at + 1).trim()]);
  }
  const t = parts.get('t')?.[0];
  const candidates = parts.get('v1') ?? [];
  if (!t || candidates.length === 0) throw new WebhookVerificationError('missing_headers', 'missing Ferrazio-Signature');
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const timestamp = freshTimestamp(t, now, input.toleranceSeconds ?? CHECKOUT_SIGNATURE_TOLERANCE_SECONDS);
  const expected = await hmacHex(input.secret, `${timestamp}.${body}`);
  // Every candidate is compared, so the time does not tell which one matched.
  let ok = false;
  for (const c of candidates) ok = sameText(expected, c) || ok;
  if (!ok) throw new WebhookVerificationError('invalid_signature', 'Ferrazio-Signature does not match');
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    throw new WebhookVerificationError('invalid_payload', 'body is not JSON');
  }
  const e = event as Partial<CheckoutDirectEvent> | null;
  if (!e || typeof e.id !== 'string' || typeof e.type !== 'string' || !DIRECT_TYPES.has(e.type) || typeof e.data?.checkout_id !== 'string') {
    throw new WebhookVerificationError('invalid_payload', 'not a checkout event');
  }
  return e as CheckoutDirectEvent;
}

/** Test helper and reference: the signature the service writes for a body. */
export async function signCheckoutWebhook(secret: string, body: string, timestamp: number): Promise<string> {
  return `t=${timestamp},v1=${await hmacHex(secret, `${timestamp}.${body}`)}`;
}

/** Test helper and reference: the `fz_sig` the service writes for a return. */
export async function signCheckoutReturn(secret: string, checkoutId: string, status: CheckoutReturnStatus, timestamp: number): Promise<string> {
  return hmacHex(secret, `${checkoutId}.${status}.${timestamp}`);
}
