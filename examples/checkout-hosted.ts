/**
 * Hosted checkout in two steps: your server creates the basket and sends the
 * buyer to the Ferrazio page; the Ferrazio sends the buyer back and tells your
 * server by webhook.
 *
 *   FERRAZIO_API_KEY=fz_... bun examples/checkout-hosted.ts
 *
 * `return_url` and `cancel_url` must be on a domain the tenant has verified
 * (`fz.checkout.registerTenantDomain`). The buyer comes back with
 * `fz_status=paid` or `fz_status=canceled` in the query: that is a hint for the
 * screen, never proof of payment.
 */
import { createServer } from 'node:http';
import { Ferrazio, WebhookVerificationError, isCheckoutEvent } from '../src/index.js';

const fz = new Ferrazio();
const verifier = fz.webhooks.verifier();
const seen = new Set<string>();

async function startCheckout(orderId: string) {
  const basket = await fz.checkout.create({
    destination_wallet_id: process.env.FERRAZIO_WALLET_ID ?? '',
    currency: 'BRL',
    allowed_methods: ['pix', 'card', 'boleto'],
    items: [{ description: `Pedido ${orderId}`, quantity: '1', unit_price: '129.90' }],
    return_url: `https://loja.example.com/pedido/${orderId}`,
    cancel_url: `https://loja.example.com/carrinho`,
    locale: 'pt-BR',
  });
  // Keep basket.id next to the order: the webhook and getOne speak this id.
  return basket;
}

createServer(async (request, response) => {
  if (request.method === 'POST' && request.url === '/pedidos') {
    const basket = await startCheckout(String(Date.now()));
    response.writeHead(303, { Location: basket.public_url }).end();
    return;
  }

  if (request.method === 'POST' && request.url === '/webhooks/ferrazio') {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    try {
      const event = await verifier.verify(Buffer.concat(chunks), request.headers);
      const key = `${event.eventId}:${event.deliveryId}`;
      if (!seen.has(key) && isCheckoutEvent(event)) {
        seen.add(key);
        // `submitted` is not a payment: confirm on the basket before shipping.
        const basket = await fz.checkout.getOne(event.payload.checkout_id);
        console.log(event.type, event.payload.checkout_id, basket);
      }
      response.writeHead(204).end();
    } catch (error) {
      if (!(error instanceof WebhookVerificationError)) throw error;
      response.writeHead(400).end(error.reason);
    }
    return;
  }

  response.writeHead(404).end();
}).listen(3000);
