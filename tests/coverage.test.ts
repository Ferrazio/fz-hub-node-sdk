import { describe, expect, test } from 'bun:test';
import { breakingSpecChanges, minifiedText, sha256, snapshotText, type Json } from '../scripts/spec.js';
import {
  AuthenticationError,
  BadRequestError,
  Ferrazio,
  FerrazioAbortError,
  FerrazioConnectionError,
  FerrazioError,
  FerrazioTimeoutError,
  ModuleNotEntitledError,
  PreconditionFailedError,
  StepUpRequiredError,
  WebhookVerificationError,
  WebhookVerifier,
  verifyWebhookSignature,
  type FetchLike,
} from '../src/index.js';
import { apiErrorFrom, parseRetryAfter } from '../src/core/errors.js';
import { parseJson, reviverHasSource } from '../src/core/http.js';

type Call = { url: string; init: RequestInit };

function client(handler: (call: Call) => Response | Promise<Response>, options: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url: String(url), init: init as RequestInit };
    calls.push(call);
    return handler(call);
  };
  return { fz: new Ferrazio({ env: false, baseUrl: 'https://gw.test', fetch, ...options }), calls };
}

const header = (call: Call, name: string) => new Headers(call.init.headers).get(name);

describe('client setters and webhook helpers', () => {
  test('baseUrl, setApiKey, setAccessToken and setOrganization', async () => {
    const { fz, calls } = client(() => Response.json({}));
    expect(fz.baseUrl).toBe('https://gw.test');
    fz.setApiKey('k1').setOrganization('org-1');
    await fz.request('GET', '/v1/me');
    expect(header(calls[0]!, 'authorization')).toBe('ApiKey k1');
    expect(header(calls[0]!, 'x-organization-id')).toBe('org-1');
    fz.setAccessToken({ getAccessToken: () => 'tok' }).setOrganization(undefined);
    await fz.request('GET', '/v1/me');
    expect(header(calls[1]!, 'authorization')).toBe('Bearer tok');
    expect(header(calls[1]!, 'x-organization-id')).toBeNull();
    fz.setAccessToken(undefined).setApiKey(undefined);
    await fz.request('GET', '/v1/me');
    expect(header(calls[2]!, 'authorization')).toBeNull();
  });

  test('webhooks.keys and verifier load the signing keys', async () => {
    const key = { kid: 'v1', kty: 'OKP', crv: 'Ed25519', x: 'AAAA' };
    const { fz, calls } = client((call) => Response.json(call.url.endsWith('/v1/hooks/signing-keys') ? { keys: [key] } : {}));
    expect(await fz.webhooks.keys()).toEqual([key]);
    const empty = client(() => Response.json({}));
    expect(await empty.fz.webhooks.keys()).toEqual([]);
    const verifier = fz.webhooks.verifier();
    expect(verifier).toBeInstanceOf(WebhookVerifier);
    const error: any = await verifier.verify('{}', {}).catch((e: any) => e);
    expect(error).toBeInstanceOf(WebhookVerificationError);
    expect(calls.filter((c) => c.url.endsWith('/v1/hooks/signing-keys')).length).toBe(2);
  });
});

describe('oauth app routes', () => {
  const app = { clientId: 'app 1', clientSecret: 's:x' };

  test('refresh grant, revoke, installation, signingKeys and verifier', async () => {
    const { fz, calls } = client((call) => {
      if (call.url.endsWith('/revoke')) return new Response(null, { status: 200 });
      if (call.url.endsWith('/signing-keys')) return Response.json({ keys: [{ kid: 'a', kty: 'OKP', crv: 'Ed25519', x: 'AA' }] });
      if (call.url.endsWith('/installation')) return Response.json({ installation_id: 'i1' });
      return Response.json({ access_token: 'a' });
    });
    expect((await fz.oauthApp.token(app, { grantType: 'refresh_token', refreshToken: 'r1', scope: 'x y' })).access_token).toBe('a');
    expect(calls[0]!.init.body).toBe('grant_type=refresh_token&refresh_token=r1&scope=x+y');
    expect(header(calls[0]!, 'authorization')).toBe(`Basic ${btoa('app%201:s%3Ax')}`);
    expect(header(calls[0]!, 'content-type')).toBe('application/x-www-form-urlencoded');

    expect(await fz.oauthApp.revoke(app, 'tok', 'refresh_token')).toBeUndefined();
    expect(calls[1]!.init.body).toBe('token=tok&token_type_hint=refresh_token');

    expect((await fz.oauthApp.installation()).installation_id).toBe('i1');
    expect((await fz.oauthApp.signingKeys())[0]!.kid).toBe('a');
    const empty = client(() => Response.json({}));
    expect(await empty.fz.oauthApp.signingKeys()).toEqual([]);
    expect(fz.oauthApp.verifier({ toleranceSeconds: 10 })).toBeInstanceOf(WebhookVerifier);
    await fz.oauthApp.verifier().verify('{}', {}).catch(() => undefined);
    expect(calls.at(-1)!.url).toBe('https://gw.test/v1/oauth/signing-keys');
  });
});

describe('json without reviver source', () => {
  test('quotes unsafe integers before parsing on older engines', () => {
    expect(parseJson('{"id":12345678901234567890,"n":1}', false)).toEqual({ id: '12345678901234567890', n: 1 });
    expect(reviverHasSource()).toBe(true);
    expect(reviverHasSource((() => 1) as typeof JSON.parse)).toBe(false);
    expect(reviverHasSource((() => { throw new SyntaxError('no reviver'); }) as typeof JSON.parse)).toBe(false);
  });
});

describe('oauth code grant', () => {
  test('sends code, redirect and verifier', async () => {
    const { fz, calls } = client(() => Response.json({ access_token: 'a' }));
    await fz.oauthApp.token({ clientId: 'c', clientSecret: 's' }, { grantType: 'authorization_code', code: 'k', redirectUri: 'https://app/cb', codeVerifier: 'v' });
    expect(calls[0]!.init.body).toBe('grant_type=authorization_code&code=k&redirect_uri=https%3A%2F%2Fapp%2Fcb&code_verifier=v');
  });
});

describe('error mapping', () => {
  const init = (status: number, body?: unknown) => ({ status, method: 'GET', path: '/v1/x', headers: new Headers(), body });

  test('specific classes per status', () => {
    expect(apiErrorFrom(init(400))).toBeInstanceOf(BadRequestError);
    expect(apiErrorFrom(init(401, { code: 'other' }))).toBeInstanceOf(AuthenticationError);
    expect(apiErrorFrom(init(401))).toBeInstanceOf(AuthenticationError);
    expect(apiErrorFrom(init(402))).toBeInstanceOf(ModuleNotEntitledError);
    expect(apiErrorFrom(init(409)).name).toBe('ConflictError');
    expect(apiErrorFrom(init(412))).toBeInstanceOf(PreconditionFailedError);
    expect(apiErrorFrom(init(428))).toBeInstanceOf(StepUpRequiredError);
  });

  test('Retry-After as an HTTP date', () => {
    const later = new Date(Date.now() + 30_000).toUTCString();
    const seconds = parseRetryAfter(later)!;
    expect(seconds).toBeGreaterThan(25);
    expect(seconds).toBeLessThanOrEqual(30);
    expect(parseRetryAfter(new Date(0).toUTCString())).toBe(0);
    expect(parseRetryAfter('not a date')).toBeUndefined();
  });

  test('keeps the cause where the engine drops the option', () => {
    // Emulates an engine without ES2022 causes: the base constructor ignores the option.
    const Base = globalThis.Error;
    function LegacyError(this: unknown, message?: string) {
      return Reflect.construct(Base, [message], new.target);
    }
    LegacyError.prototype = Base.prototype;
    Object.setPrototypeOf(FerrazioError, LegacyError);
    try {
      const error = new FerrazioError('x', { cause: 'why' });
      expect(error.cause).toBe('why');
      expect(error).toBeInstanceOf(Error);
    } finally {
      Object.setPrototypeOf(FerrazioError, Base);
    }
  });
});

describe('http edge cases', () => {
  test('no global fetch', () => {
    const saved = globalThis.fetch;
    // @ts-expect-error removing fetch on purpose
    delete globalThis.fetch;
    try {
      expect(() => new Ferrazio({ env: false })).toThrow('No global fetch found');
    } finally {
      globalThis.fetch = saved;
    }
  });

  test('the default fetch wrapper delegates to the global fetch', async () => {
    const saved = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ ok: 1 })) as unknown as typeof fetch;
    try {
      expect(await new Ferrazio({ env: false, baseUrl: 'https://gw.test' }).request<object>('GET', '/v1/me')).toEqual({ ok: 1 });
    } finally {
      globalThis.fetch = saved;
    }
  });

  test('retries a GET after a connection error', async () => {
    let n = 0;
    const { fz } = client(() => {
      if (n++ === 0) throw new Error('reset');
      return Response.json({ ok: true });
    });
    expect(await fz.request<object>('GET', '/v1/me')).toEqual({ ok: true });
    expect(n).toBe(2);
  });

  test('timeout 0 disables the timer; a URLSearchParams form body is sent as is', async () => {
    const { fz, calls } = client(() => Response.json({}), { timeout: 0 });
    await (fz as unknown as { _http: { request(spec: unknown): Promise<unknown> } })._http.request({
      method: 'POST',
      path: '/v1/x',
      body: new URLSearchParams({ a: '1 2' }),
      bodyType: 'form',
    });
    expect(calls[0]!.init.body).toBe('a=1+2');
  });

  test('a body that is not JSON', async () => {
    const { fz } = client(() => new Response('<html>', { status: 200, headers: { 'content-type': 'application/json' } }));
    const error: any = await fz.request('GET', '/v1/me').catch((e: any) => e);
    expect(error).toBeInstanceOf(FerrazioError);
    expect(error.message).toContain('Expected a JSON body');
  });

  test('a connection lost while reading the body', async () => {
    const broken = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error('socket hang up'));
          },
        }),
      );
    const { fz } = client(broken);
    const error: any = await fz.request('GET', '/v1/me').catch((e: any) => e);
    expect(error).toBeInstanceOf(FerrazioConnectionError);
    expect(error.message).toBe('Lost the connection while reading the response from https://gw.test: socket hang up');
  });

  const stalled = (call: Call) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"a":'));
          call.init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
        },
      }),
    );

  test('the timeout also covers the body read', async () => {
    const { fz } = client(stalled, { timeout: 20 });
    const error: any = await fz.request('GET', '/v1/me').catch((e: any) => e);
    expect(error).toBeInstanceOf(FerrazioTimeoutError);
  });

  test('the caller can abort during the body read', async () => {
    const { fz } = client(stalled, { timeout: 0 });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    const error: any = await fz.request('GET', '/v1/me', { signal: controller.signal }).catch((e: any) => e);
    expect(error).toBeInstanceOf(FerrazioAbortError);
  });

  test('aborting during the retry wait', async () => {
    const { fz } = client(() => new Response('', { status: 503, headers: { 'retry-after': '1' } }));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    const error: any = await fz.request('GET', '/v1/me', { signal: controller.signal }).catch((e: any) => e);
    expect(error).toBeInstanceOf(FerrazioAbortError);
  });

  test('a fetch that rejects with something other than an Error', async () => {
    const { fz } = client(() => {
      throw 'boom';
    }, { maxRetries: 0 });
    const error: any = await fz.request('GET', '/v1/me').catch((e: any) => e);
    expect(error.message).toBe('Could not reach https://gw.test: boom');
  });
});

describe('bodies that fail to cancel or read', () => {
  const errored = (status: number, headers: Record<string, string> = {}) =>
    new Response(new ReadableStream({ start: (c) => c.error(new Error('gone')) }), { status, headers });

  test('a 204, a retried 503 and an error body whose stream already failed', async () => {
    expect(await client(() => errored(204)).fz.request('GET', '/v1/x')).toBeUndefined();
    let n = 0;
    const { fz } = client(() => (n++ === 0 ? errored(503, { 'retry-after': '0' }) : Response.json({ ok: 1 })));
    expect(await fz.request<object>('GET', '/v1/x')).toEqual({ ok: 1 });
    const error: any = await client(() => errored(404)).fz.request('GET', '/v1/x').catch((e: any) => e);
    expect(error.status).toBe(404);
    expect(error.body).toBeUndefined();
  });
});

describe('webhook verifier internals', () => {
  test('a malformed key is a failing signature', async () => {
    const now = Math.floor(Date.now() / 1000);
    const headers = { 'X-Ferrazio-Key-Id': 'bad', 'X-Ferrazio-Timestamp': String(now), 'X-Ferrazio-Signature': 'AAAA' };
    const error: any = await verifyWebhookSignature({ rawBody: '{}', headers, keys: [{ kid: 'bad', kty: 'OKP', crv: 'Ed25519', x: '!' }] }).catch((e: any) => e);
    expect(error.reason).toBe('invalid_signature');
  });

  test('concurrent verifications share one key fetch', async () => {
    let fetches = 0;
    const verifier = new WebhookVerifier({
      fetchKeys: async () => {
        fetches++;
        await new Promise((r) => setTimeout(r, 10));
        return [];
      },
    });
    await Promise.all([verifier.verify('{}', {}).catch(() => undefined), verifier.verify('{}', {}).catch(() => undefined)]);
    expect(fetches).toBe(1);
  });
});

describe('spec snapshot helpers', () => {
  test('snapshot, minified text and sha256', () => {
    const text = snapshotText({ a: [1] });
    expect(text).toBe('{\n "a": [\n  1\n ]\n}\n');
    expect(minifiedText(text)).toBe('{"a":[1]}');
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  test('items and bare schemas retyped', () => {
    const doc = (schemas: Json): Json => ({ paths: {}, components: { schemas } });
    const before = doc({ List: { type: 'array', items: { type: 'string' } }, Deep: { type: 'array', items: { type: 'object', properties: { a: { type: 'string' } } } }, Bare: { type: 'string' } });
    const after = doc({ List: { type: 'array', items: { type: 'integer' } }, Deep: { type: 'array', items: { type: 'object', properties: {} } }, Bare: { type: 'integer' } });
    const nullable = breakingSpecChanges(doc({ N: { type: ['string', 'null'] } }), doc({ N: { type: ['integer', 'null'] } }));
    expect(nullable).toEqual(['schema retyped: N string -> integer']);
    expect(breakingSpecChanges(before, after)).toEqual([
      'items retyped: List string -> integer',
      'field removed: Deep[].a',
      'schema retyped: Bare string -> integer',
    ]);
  });
});
