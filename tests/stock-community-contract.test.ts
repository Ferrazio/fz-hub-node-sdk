import { describe, expect, test } from 'bun:test';
import { Ferrazio, type FetchLike } from '../src/index.js';

function client(reply: unknown) {
  const seen: { url: string; method: string }[] = [];
  const fetch: FetchLike = async (url, init) => {
    seen.push({ url: String(url), method: String(init?.method) });
    return Response.json(reply);
  };
  const fz = new Ferrazio({ token: 't', baseUrl: 'https://gate.example.com', fetch, env: false, maxRetries: 0 });
  return { fz, seen };
}

describe('ics import modes', () => {
  test('analyze goes in the query and the report carries committed', async () => {
    const report = { committed: false, created: 2, updated: 0, unchanged: 0, failed: 1, errors: [], more_errors: false, truncated: false };
    const { fz, seen } = client(report);
    const form = new FormData();
    form.append('file', new Blob(['BEGIN:VCALENDAR']), 'a.ics');
    const out = await fz.community.calendar.importIcs('42', form, { mode: 'analyze' });
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.url).toBe('https://gate.example.com/v1/community/calendars/42/import?mode=analyze');
    expect(out.committed).toBe(false);
  });
});

describe('stock lists', () => {
  test('listBins sends the cursor as after_id and exposes next_page_token', async () => {
    const { fz, seen } = client({ items: [], next_page_token: 'abc' });
    const page = await fz.stock.addressing.listBins({ warehouse_id: '7', after_id: 'p1' });
    expect(seen[0]!.url).toContain('after_id=p1');
    expect(page.next_page_token).toBe('abc');
  });

  test('quotation and purchase request detail hit GET /{id}', async () => {
    const { fz, seen } = client({});
    await fz.stock.purchasing.getQuotation('9');
    await fz.stock.purchasing.getPurchaseRequest('8');
    expect(seen.map((s) => s.url)).toEqual([
      'https://gate.example.com/v1/stock/quotations/9',
      'https://gate.example.com/v1/stock/purchase-requests/8',
    ]);
  });
});
