import { describe, expect, test } from 'bun:test';
import { Ferrazio, type FetchLike, type Schemas } from '../src/index.js';

function client(reply: unknown, status = 200) {
  const seen: { url: string; method: string; body: unknown }[] = [];
  const fetch: FetchLike = async (url, init) => {
    seen.push({ url: String(url), method: String(init?.method), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json(reply, { status });
  };
  const fz = new Ferrazio({ token: 't', baseUrl: 'https://gate.example.com', fetch, env: false, maxRetries: 0 });
  return { fz, seen };
}

describe('AI uses without an agent (ADR-0416 D9)', () => {
  test('the list lives under /v1/ai/consumers and brings every kind', async () => {
    const item: Schemas.AiConsumer = {
      kind: 'community_meeting',
      label: 'Resumo de reunião da Comunidade',
      authorized: true,
      grant_id: '31',
      granted_via: 'migration',
      granted_at: '2026-12-19T12:00:00Z',
      granted_by_member_id: null,
    };
    const { fz, seen } = client({ items: [item] });
    const list = await fz.ai.consumers.listAiConsumers();
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['GET https://gate.example.com/v1/ai/consumers']);
    expect(list.items[0]).toEqual(item);
  });

  test('turning a use on or off carries only authorized', async () => {
    const { fz, seen } = client({});
    const kind: Schemas.AiConsumerKind = 'marketing_campaign';
    const body: Schemas.AiConsumerBody = { authorized: false };
    await fz.ai.consumers.setAiConsumer(kind, body);
    expect(seen[0]).toEqual({ url: 'https://gate.example.com/v1/ai/consumers/marketing_campaign', method: 'PUT', body });
  });

  test('a use turned off comes back as an error with its code', async () => {
    const { fz } = client({ error: 'precondition_failed', code: 'ai_consumer_not_authorized', message: 'desligado' }, 412);
    const err = await fz.ai.chat
      .sendMessage('7', { text: 'oi', request_key: 'k1' })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 412, code: 'ai_consumer_not_authorized' });
  });

  test('path kinds are escaped', async () => {
    const { fz, seen } = client({});
    await fz.ai.consumers.setAiConsumer('../agents', { authorized: true });
    expect(seen[0]!.url).toBe('https://gate.example.com/v1/ai/consumers/..%2Fagents');
  });
});
