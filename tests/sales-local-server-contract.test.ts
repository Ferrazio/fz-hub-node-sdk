import { describe, expect, test } from 'bun:test';
import { Ferrazio, type FetchLike } from '../src/index.js';
import type { LocalModuleDto, LocalServerPairedDto, LocalServerSeqDto } from '../src/generated/schemas.js';

function client(reply: unknown) {
  const seen: { url: string; method: string }[] = [];
  const fetch: FetchLike = async (url, init) => {
    seen.push({ url: String(url), method: String(init?.method) });
    return Response.json(reply);
  };
  const fz = new Ferrazio({ token: 't', baseUrl: 'https://gate.example.com', fetch, env: false, maxRetries: 0 });
  return { fz, seen };
}

const signed = {
  headers: { 'x-fz-server': '1', 'x-fz-timestamp': '0', 'x-fz-nonce': 'n', 'x-fz-signature': 's' },
};

describe('store server seq', () => {
  test('carries the paid module and announces it', async () => {
    const module: LocalModuleDto = { level: 'full', valid_until: '2027-01-01T00:00:00Z' };
    const reply: LocalServerSeqDto = {
      collections: [],
      server_time: '2026-12-03T00:00:00Z',
      capabilities: ['store_note', 'local_module'],
      local_module: module,
    };
    const { fz, seen } = client(reply);
    const out = await fz.sales.localServer.localServerSeq(signed);
    expect(seen[0]!.url).toBe('https://gate.example.com/v1/sales/local-servers/seq');
    expect(out.capabilities).toContain('local_module');
    expect(out.local_module).toEqual(module);
  });

  test('an older hub without the field still reads', async () => {
    const { fz } = client({ collections: [], server_time: 'x', capabilities: [] });
    const out = await fz.sales.localServer.localServerSeq(signed);
    expect(out.local_module ?? null).toBeNull();
  });
});

describe('store server pairing', () => {
  test('hands the App bundle keys', async () => {
    const reply: LocalServerPairedDto = {
      app_bundle_keys: ['k1'],
      name: 'Loja',
      nfce_series: null,
      organization_id: '2',
      server_id: '3',
      server_time: 'x',
      tenant_id: '4',
      warehouse_id: '5',
    };
    const { fz, seen } = client(reply);
    const out = await fz.sales.localServer.pairLocalServer({ code: 'c', public_key: 'p' });
    expect(seen[0]!.method).toBe('POST');
    expect(out.app_bundle_keys).toEqual(['k1']);
  });
});
