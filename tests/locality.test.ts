import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localityOf } from '../src/index.js';

const operations: { method: string; path: string; locality?: unknown }[] = JSON.parse(readFileSync(join(import.meta.dir, '../openapi/operations.json'), 'utf8'));
const spec = JSON.parse(readFileSync(join(import.meta.dir, '../openapi/openapi.json'), 'utf8'));

describe('localityOf', () => {
  test('gives back the x-fz-locality of every labelled operation of the document', () => {
    let labelled = 0;
    for (const [path, item] of Object.entries<any>(spec.paths)) {
      for (const [method, operation] of Object.entries<any>(item)) {
        const label = operation?.['x-fz-locality'];
        if (!label) continue;
        labelled++;
        expect(localityOf(method, path)).toEqual({ locality: label.locality, offline_write: label.offline_write, sync: label.sync, conflict: label.conflict, owner: label.owner });
      }
    }
    expect(labelled).toBeGreaterThan(0);
    expect(operations.filter((operation) => operation.locality).length).toBe(labelled);
  });

  test('matches a concrete path, ignores the query and prefers a literal segment', () => {
    expect(localityOf('post', '/v1/sales/local-servers/abc-123/revoke?x=1')).toEqual(localityOf('POST', '/v1/sales/local-servers/{id}/revoke'));
    expect(localityOf('POST', '/v1/sales/local-servers/pair')).toEqual(localityOf('POST', '/v1/sales/local-servers/pair'));
    expect(localityOf('GET', '/v1/sales/local-servers/feed')?.offline_write).toBe('read_only');
  });

  test('trailing slashes are ignored and a long run of them stays fast', () => {
    expect(localityOf('GET', '/v1/sales/local-servers/feed///')).toEqual(localityOf('GET', '/v1/sales/local-servers/feed'));
    const started = performance.now();
    expect(localityOf('GET', `/${'/'.repeat(100_000)}x`)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(500);
  });

  test('an unknown route has no label', () => {
    expect(localityOf('GET', '/v1/nowhere/at-all')).toBeUndefined();
    expect(localityOf('DELETE', '/v1/sales/local-servers/pair')).toBeUndefined();
  });
});
