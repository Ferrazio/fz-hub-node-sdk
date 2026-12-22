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

describe('usage assistant (ADR-0409)', () => {
  test('status, screen, usage and settings live under /v1/ai/guide', async () => {
    const { fz, seen } = client({ items: [], next_page_token: '' });
    await fz.ai.guide.getStatus();
    await fz.ai.guide.getScreen({ n: '32.1', route: '/projetos', title: 'Projetos' });
    await fz.ai.guide.myUsage({ month: '2026-12' });
    await fz.ai.guide.listUsage({ month: '2026-12', page_size: 50 });
    await fz.ai.guide.getSettings();
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'GET https://gate.example.com/v1/ai/guide/status',
      'GET https://gate.example.com/v1/ai/guide/screen?n=32.1&route=%2Fprojetos&title=Projetos',
      'GET https://gate.example.com/v1/ai/guide/usage/me?month=2026-12',
      'GET https://gate.example.com/v1/ai/guide/usage?month=2026-12&page_size=50',
      'GET https://gate.example.com/v1/ai/guide/settings',
    ]);
  });

  test('settings carry only enabled and the caps', async () => {
    const { fz, seen } = client({});
    const body: Schemas.AiGuideSettingsBody = { enabled: true, monthly_cap_brl: '50.00', member_cap_brl: null };
    await fz.ai.guide.putSettings(body);
    expect(seen[0]).toEqual({ url: 'https://gate.example.com/v1/ai/guide/settings', method: 'PUT', body });
  });

  test('conversations are apart from the AI center chat', async () => {
    const { fz, seen } = client({ items: [], next_page_token: '' });
    await fz.ai.guide.listConversations({ q: 'estoque' });
    await fz.ai.guide.createConversation({});
    await fz.ai.guide.getConversation('7');
    await fz.ai.guide.listMessages('7');
    await fz.ai.guide.stopMessage('7', '9');
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'GET https://gate.example.com/v1/ai/guide/conversations?q=estoque',
      'POST https://gate.example.com/v1/ai/guide/conversations',
      'GET https://gate.example.com/v1/ai/guide/conversations/7',
      'GET https://gate.example.com/v1/ai/guide/conversations/7/messages',
      'POST https://gate.example.com/v1/ai/guide/conversations/7/messages/9/stop',
    ]);
  });

  test('a question goes with its key and the screen, and comes back as the raw stream', async () => {
    const sse = 'event: started\ndata: {}\n\n';
    const seen: { url: string; body: unknown }[] = [];
    const fetch: FetchLike = async (url, init) => {
      seen.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
    };
    const fz = new Ferrazio({ token: 't', baseUrl: 'https://gate.example.com', fetch, env: false, maxRetries: 0 });
    const body: Schemas.AiGuideSendBody = {
      text: 'Como crio um projeto?',
      request_key: 'k1',
      screen: { n: '32.1', route: '/projetos', title: 'Projetos' },
    };
    const res = await fz.ai.guide.sendMessage('7', body);
    expect(seen[0]).toEqual({ url: 'https://gate.example.com/v1/ai/guide/conversations/7/messages', body });
    expect(await res.text()).toBe(sse);
  });

  test('a refusal before the stream is an error with its code', async () => {
    const { fz } = client({ error: 'precondition_failed', code: 'ai_guide_disabled', message: 'desligado' }, 412);
    const err = await fz.ai.guide.sendMessage('7', { text: 'oi', request_key: 'k2' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 412, code: 'ai_guide_disabled' });
  });

  test('path ids are escaped', async () => {
    const { fz, seen } = client({});
    await fz.ai.guide.getConversation('../settings');
    expect(seen[0]!.url).toBe('https://gate.example.com/v1/ai/guide/conversations/..%2Fsettings');
  });
});
