import { describe, expect, test } from 'bun:test';
import { Ferrazio, type FetchLike } from '../src/index.js';

function client(reply: unknown) {
  const seen: { url: string; method: string; body: unknown }[] = [];
  const fetch: FetchLike = async (url, init) => {
    seen.push({ url: String(url), method: String(init?.method), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json(reply);
  };
  const fz = new Ferrazio({ token: 't', baseUrl: 'https://gate.example.com', fetch, env: false, maxRetries: 0 });
  return { fz, seen };
}

describe('agents in the AI hub (ADR-0416)', () => {
  test('the hub routes live under /v1/ai/agents', async () => {
    const { fz, seen } = client({ items: [], next_page_token: '' });
    await fz.ai.agents.listAgents();
    await fz.ai.agents.getProfile();
    await fz.ai.agents.listAgentRequests();
    await fz.ai.agents.listAgentLinks('5');
    await fz.ai.agents.listAgentGrants('5');
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'GET https://gate.example.com/v1/ai/agents',
      'GET https://gate.example.com/v1/ai/agents/profile',
      'GET https://gate.example.com/v1/ai/agents/requests',
      'GET https://gate.example.com/v1/ai/agents/5/links',
      'GET https://gate.example.com/v1/ai/agents/5/grants',
    ]);
  });

  test('approve, deny, grant and revoke send the right method, path and body', async () => {
    const { fz, seen } = client({});
    await fz.ai.agents.approveAgentRequest('11');
    await fz.ai.agents.denyAgentRequest('12');
    await fz.ai.agents.grantAgentAccess('5', { consumer_kind: 'social_connection', consumer_id: '77' });
    await fz.ai.agents.revokeAgentGrant('5', '9', { reason: 'número desligado' });
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'POST https://gate.example.com/v1/ai/agents/requests/11/approve',
      'POST https://gate.example.com/v1/ai/agents/requests/12/deny',
      'POST https://gate.example.com/v1/ai/agents/5/grants',
      'POST https://gate.example.com/v1/ai/agents/5/grants/9/revoke',
    ]);
    expect(seen[2]!.body).toEqual({ consumer_kind: 'social_connection', consumer_id: '77' });
    expect(seen[3]!.body).toEqual({ reason: 'número desligado' });
  });

  test('path ids are escaped', async () => {
    const { fz, seen } = client({});
    await fz.ai.agents.getAgent('../profile');
    expect(seen[0]!.url).toBe('https://gate.example.com/v1/ai/agents/..%2Fprofile');
  });
});

describe('agent assignment in Social', () => {
  test('the assignment resource does not shadow the legacy social.ai.agents', async () => {
    const { fz, seen } = client({ items: [], next_page_token: '' });
    await fz.social.aiAgents.getConnectionAgent('3');
    await fz.social.aiAgents.putConnectionAgent('3', { agent_id: '5', schedule: null });
    await fz.social.aiAgents.listAgentAssignments();
    await fz.social.ai.agents.listAgents();
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'GET https://gate.example.com/v1/social/connections/3/ai-agent',
      'PUT https://gate.example.com/v1/social/connections/3/ai-agent',
      'GET https://gate.example.com/v1/social/ai-agents/assignments',
      'GET https://gate.example.com/v1/social/ai/agents',
    ]);
    expect(seen[1]!.body).toEqual({ agent_id: '5', schedule: null });
  });
});
