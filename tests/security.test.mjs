import { describe, it, expect, vi } from 'vitest';
import { spark, serve, request, cookieHeader, delay } from './helpers.mjs';

const { security, cors, rateLimit, bodyParser, session } = spark;

describe('security headers', () => {
  it('sets the documented headers by default', async () => {
    const { port } = await serve((app) => {
      app.use(security());
      app.get('/', (ctx) => ctx.text('ok'));
    });
    const { headers } = await request(port);
    expect(headers).toMatchObject({
      'content-security-policy': expect.stringContaining("default-src 'self'"),
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin',
      'x-dns-prefetch-control': 'off',
      'x-frame-options': 'DENY',
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'x-download-options': 'noopen',
      'x-content-type-options': 'nosniff',
      'origin-agent-cluster': '?1',
      'x-permitted-cross-domain-policies': 'none',
      'referrer-policy': 'no-referrer',
      'x-xss-protection': '1; mode=block',
    });
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['x-powered-by']).toBeUndefined();
  });

  it('keeps defaults for options passed as undefined', async () => {
    const { port } = await serve((app) => {
      app.use(security({ hsts: undefined, frameguard: undefined }));
      app.use(security.xssProtection({ escapeHtml: undefined }));
      app.use(security.requestSizeLimit({ limit: undefined }));
      app.get('/', (ctx) => ctx.html('<b>x</b>'));
      app.post('/', (ctx) => ctx.text('ok'));
    });
    const res = await request(port, { path: '/' });
    expect(res.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.text).toContain('&lt;b&gt;');
    const big = await request(port, {
      method: 'POST',
      path: '/',
      headers: { 'content-type': 'text/plain', 'content-length': String(2 * 1024 * 1024) },
    });
    expect(big.status).toBe(413);
  });

  it('applies options and lets headers be disabled', async () => {
    const { port } = await serve((app) => {
      app.use(
        security({
          contentSecurityPolicy: { 'script-src': "'self' https://cdn.example", 'img-src': false },
          hsts: { maxAge: 60, includeSubDomains: false, preload: true },
          frameguard: { action: 'SAMEORIGIN' },
          referrerPolicy: 'same-origin',
          xssFilter: false,
          crossOriginEmbedderPolicy: false,
        })
      );
      app.get('/', (ctx) => ctx.text('ok'));
    });
    const { headers } = await request(port);
    expect(headers['content-security-policy']).toContain("script-src 'self' https://cdn.example");
    expect(headers['content-security-policy']).not.toContain('img-src');
    expect(headers['strict-transport-security']).toBe('max-age=60; preload');
    expect(headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(headers['referrer-policy']).toBe('same-origin');
    expect(headers['x-xss-protection']).toBeUndefined();
    expect(headers['cross-origin-embedder-policy']).toBeUndefined();
  });

  it('rejects CRLF in frameguard domains', async () => {
    const { port } = await serve((app) => {
      app.use(
        security({ frameguard: { action: 'allow-from', domain: 'evil.com\r\nX-Injected: 1' } })
      );
      app.get('/', (ctx) => ctx.text('ok'));
    });
    const res = await request(port);
    expect(res.status).toBe(500);
    expect(res.headers['x-injected']).toBeUndefined();
  });

  it('requestSizeLimit rejects by Content-Length', async () => {
    const { port } = await serve((app) => {
      app.use(security.requestSizeLimit({ limit: 10 }));
      app.post('/', (ctx) => ctx.text('ok'));
    });
    expect(
      (
        await request(port, {
          method: 'POST',
          headers: { 'content-length': 20 },
          body: 'x'.repeat(20),
        })
      ).status
    ).toBe(413);
    expect(
      (await request(port, { method: 'POST', headers: { 'content-length': 1 }, body: 'x' })).status
    ).toBe(200);
    // Chunked bodies carry no Content-Length: bodyParser's limit covers those
    expect((await request(port, { method: 'POST', body: 'x'.repeat(20) })).status).toBe(200);
  });

  it('xssProtection escapes HTML and JSON string values without prototype tricks', async () => {
    const { port } = await serve((app) => {
      app.use(security.xssProtection());
      app.get('/html', (ctx) => ctx.html('<script>alert(1)</script>'));
      app.get('/json', (ctx) => ctx.json(JSON.parse('{"__proto__":{"x":"<b>"},"name":"<i>"}')));
    });
    expect((await request(port, { path: '/html' })).text).toBe(
      '&lt;script&gt;alert(1)&lt;/script&gt;'
    );
    expect((await request(port, { path: '/json' })).json()).toEqual(
      JSON.parse('{"__proto__":{"x":"&lt;b&gt;"},"name":"&lt;i&gt;"}')
    );
  });
});

describe('CORS', () => {
  const corsApp = (options) =>
    serve((app) => {
      app.use(cors(options));
      app.get('/', (ctx) => ctx.text('ok'));
      app.options('/plain-options', (ctx) => ctx.status(200).text('route'));
    });

  it('is disabled by default', async () => {
    const { port } = await corsApp();
    const res = await request(port, { headers: { origin: 'https://evil.example' } });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('allows whitelisted origins only and sends Vary: Origin', async () => {
    const { port } = await corsApp({
      origin: ['https://a.example', /\.trusted\.example$/],
      credentials: true,
      exposedHeaders: ['X-Total'],
    });
    const allowed = await request(port, { headers: { origin: 'https://a.example' } });
    expect(allowed.headers['access-control-allow-origin']).toBe('https://a.example');
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');
    expect(allowed.headers['access-control-expose-headers']).toBe('X-Total');
    expect(allowed.headers.vary).toBe('Origin');

    expect(
      (await request(port, { headers: { origin: 'https://api.trusted.example' } })).headers[
        'access-control-allow-origin'
      ]
    ).toBe('https://api.trusted.example');

    const denied = await request(port, { headers: { origin: 'https://evil.example' } });
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    expect(denied.headers['access-control-allow-credentials']).toBeUndefined();
    expect(denied.headers.vary).toBe('Origin');
  });

  it('supports fixed, wildcard, reflect-all and function origins', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fixed = await corsApp({ origin: 'https://only.example' });
      expect(
        (await request(fixed.port, { headers: { origin: 'https://x' } })).headers[
          'access-control-allow-origin'
        ]
      ).toBe('https://only.example');

      const star = await corsApp({ origin: '*' });
      const starRes = await request(star.port);
      expect(starRes.headers['access-control-allow-origin']).toBe('*');
      expect(starRes.headers.vary).toBeUndefined();

      const reflect = await corsApp({ origin: true });
      expect(
        (await request(reflect.port, { headers: { origin: 'https://r.example' } })).headers[
          'access-control-allow-origin'
        ]
      ).toBe('https://r.example');
      expect(warn).toHaveBeenCalledTimes(1); // warned once at setup, not per request

      const fn = await corsApp({ origin: (ctx) => ctx.get('origin') === 'https://f.example' });
      expect(
        (await request(fn.port, { headers: { origin: 'https://f.example' } })).headers[
          'access-control-allow-origin'
        ]
      ).toBe('https://f.example');
      expect(
        (await request(fn.port, { headers: { origin: 'https://g.example' } })).headers[
          'access-control-allow-origin'
        ]
      ).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it('refuses wildcard or reflect-all origins with credentials when created', () => {
    expect(() => cors({ origin: '*', credentials: true })).toThrow(
      /cannot be used with credentials/
    );
    expect(() => cors({ origin: true, credentials: true })).toThrow(
      /cannot be used with credentials/
    );
  });

  it('answers preflight requests and passes other OPTIONS requests through', async () => {
    const { port } = await corsApp({
      origin: ['https://a.example'],
      methods: ['GET', 'POST'],
      allowedHeaders: ['X-Custom'],
      maxAge: 600,
    });
    const preflight = await request(port, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://a.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'x-custom',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers).toMatchObject({
      'access-control-allow-origin': 'https://a.example',
      'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers': 'X-Custom',
      'access-control-max-age': '600',
    });

    const plain = await request(port, { method: 'OPTIONS', path: '/plain-options' });
    expect(plain.status).toBe(200);
    expect(plain.text).toBe('route');
  });

  it('maxAge: 0 sends Access-Control-Max-Age: 0 (no preflight caching), not the 1-day default', async () => {
    const preflight = {
      method: 'OPTIONS',
      headers: { origin: 'https://a.example', 'access-control-request-method': 'GET' },
    };
    const zero = await corsApp({ origin: ['https://a.example'], maxAge: 0 });
    expect((await request(zero.port, preflight)).headers['access-control-max-age']).toBe('0');
    const unset = await corsApp({ origin: ['https://a.example'] });
    expect((await request(unset.port, preflight)).headers['access-control-max-age']).toBe('86400');
  });

  it('preflightContinue hands preflight requests to the application', async () => {
    const { port } = await corsApp({ origin: '*', preflightContinue: true });
    const res = await request(port, {
      method: 'OPTIONS',
      path: '/plain-options',
      headers: { origin: 'https://a', 'access-control-request-method': 'GET' },
    });
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-methods']).toBeDefined();
  });
});

describe('CSRF', () => {
  const csrfApp = (withSession = false) =>
    serve((app) => {
      if (withSession) app.use(session({ secret: 'session-secret' }));
      app.use(bodyParser());
      app.use(security.csrf({ secret: 'server-secret' }));
      app.get('/form', (ctx) =>
        ctx.json({ token: ctx.csrfToken(), helper: security.csrfToken(ctx) })
      );
      app.post('/transfer', (ctx) => ctx.json({ ok: true }));
    });

  it('requires a secret', () => {
    expect(() => security.csrf()).toThrow(/CSRF secret is required/);
  });

  it('accepts a token from the client it was issued to (header or body field)', async () => {
    const { port } = await csrfApp();
    const form = await request(port, { path: '/form' });
    const cookie = cookieHeader(form);
    expect(form.headers['set-cookie'][0]).toMatch(/HttpOnly; SameSite=Strict/);
    const { token, helper } = form.json();
    expect(token).toMatch(/^[a-f0-9]{80}$/);

    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/transfer',
          headers: { cookie, 'x-csrf-token': token },
        })
      ).status
    ).toBe(200);
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/transfer',
          headers: { cookie, 'x-csrf-token': helper },
        })
      ).status
    ).toBe(200);
    const viaBody = await request(port, {
      method: 'POST',
      path: '/transfer',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: `_csrf=${token}`,
    });
    expect(viaBody.status).toBe(200);
  });

  it('rejects missing, forged and cross-client tokens (previously any token was valid for everyone)', async () => {
    const { port } = await csrfApp();
    const attacker = await request(port, { path: '/form' });
    const attackerToken = attacker.json().token;
    const victim = await request(port, { path: '/form' });
    const victimCookie = cookieHeader(victim);

    const missing = await request(port, {
      method: 'POST',
      path: '/transfer',
      headers: { cookie: victimCookie },
    });
    expect(missing.status).toBe(403);
    expect(missing.json()).toEqual({ error: 'CSRF token missing' });

    const replayed = await request(port, {
      method: 'POST',
      path: '/transfer',
      headers: { cookie: victimCookie, 'x-csrf-token': attackerToken },
    });
    expect(replayed.status).toBe(403);
    expect(replayed.json()).toEqual({ error: 'Invalid CSRF token' });

    const forged = await request(port, {
      method: 'POST',
      path: '/transfer',
      headers: { cookie: victimCookie, 'x-csrf-token': 'a'.repeat(80) },
    });
    expect(forged.status).toBe(403);
  });

  it('never accepts the token from a cookie (browsers send cookies cross-site)', async () => {
    const { port } = await csrfApp();
    const form = await request(port, { path: '/form' });
    const token = form.json().token;
    const res = await request(port, {
      method: 'POST',
      path: '/transfer',
      headers: { cookie: `${cookieHeader(form)}; _csrf_token=${token}; x-csrf-token=${token}` },
    });
    expect(res.status).toBe(403);
  });

  it('binds tokens to the session when a session middleware runs first', async () => {
    const { port } = await csrfApp(true);
    const a = await request(port, { path: '/form' });
    const b = await request(port, { path: '/form' });
    const cookieA = cookieHeader(a);
    expect(cookieA).toMatch(/connect\.sid=/);
    expect(cookieA).not.toMatch(/_csrf=/);
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/transfer',
          headers: { cookie: cookieA, 'x-csrf-token': a.json().token },
        })
      ).status
    ).toBe(200);
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/transfer',
          headers: { cookie: cookieA, 'x-csrf-token': b.json().token },
        })
      ).status
    ).toBe(403);
  });
});

describe('rate limiting', () => {
  it('limits requests per client and reports the limit in headers', async () => {
    const { port } = await serve((app) => {
      app.use(rateLimit({ max: 2, windowMs: 60000 }));
      app.get('/', (ctx) => ctx.text('ok'));
    });
    const first = await request(port);
    expect(first.headers['x-ratelimit-limit']).toBe('2');
    expect(first.headers['x-ratelimit-remaining']).toBe('1');
    expect(Date.parse(first.headers['x-ratelimit-reset'])).toBeGreaterThan(Date.now());
    expect((await request(port)).status).toBe(200);
    const limited = await request(port);
    expect(limited.status).toBe(429);
    expect(limited.json()).toEqual({
      error: 'Too Many Requests',
      message: 'Too many requests, please try again later.',
    });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(60);
  });

  it('starts a new window after windowMs (previously blocked forever)', async () => {
    const { port } = await serve((app) => {
      app.use(rateLimit({ max: 1, windowMs: 100 }));
      app.get('/', (ctx) => ctx.text('ok'));
    });
    expect((await request(port)).status).toBe(200);
    expect((await request(port)).status).toBe(429);
    await delay(150);
    expect((await request(port)).status).toBe(200);
  });

  it('supports skip, keyGenerator, custom handlers and skipping successful requests', async () => {
    const reached = [];
    const { port } = await serve((app) => {
      app.use(
        rateLimit({
          max: 1,
          windowMs: 60000,
          skip: (ctx) => ctx.path === '/health',
          keyGenerator: (ctx) => ctx.get('x-api-key') || 'anon',
          onLimitReached: () => reached.push('limit'),
          handler: (ctx) => ctx.status(503).json({ custom: true }),
        })
      );
      app.use(
        '/soft',
        rateLimit({ max: 1, windowMs: 60000, skipSuccessfulRequests: true, headers: false })
      );
      app.get('/health', (ctx) => ctx.text('up'));
      app.get('/', (ctx) => ctx.text('ok'));
      app.get('/soft', (ctx) => ctx.text('soft'));
    });
    for (let i = 0; i < 3; i++) expect((await request(port, { path: '/health' })).status).toBe(200);
    expect((await request(port, { headers: { 'x-api-key': 'a' } })).status).toBe(200);
    expect((await request(port, { headers: { 'x-api-key': 'b' } })).status).toBe(200);
    const limited = await request(port, { headers: { 'x-api-key': 'a' } });
    expect(limited.status).toBe(503);
    expect(limited.json()).toEqual({ custom: true });
    expect(reached).toEqual(['limit']);
  });

  it('routes a rejecting async onLimitReached to the app error handler', async () => {
    const unhandled = [];
    const probe = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', probe);
    try {
      const { app, port } = await serve((app) => {
        app.use(
          rateLimit({
            max: 1,
            windowMs: 60000,
            onLimitReached: async () => {
              throw new Error('limit hook failed');
            },
          })
        );
        app.get('/', (ctx) => ctx.text('ok'));
      });
      expect((await request(port)).status).toBe(200);
      expect((await request(port)).status).toBe(500);
      await delay(20);
      expect(app.errors.map((error) => error.message)).toEqual(['limit hook failed']);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', probe);
    }
  });

  it('MemoryStore evicts the least recently used key at maxKeys', async () => {
    const store = new rateLimit.MemoryStore({ maxKeys: 2 });
    await store.incr('a', 1000);
    await delay(2);
    await store.incr('b', 1000);
    await store.incr('c', 1000);
    expect(store.store.has('a')).toBe(false);
    expect((await store.incr('b', 1000)).totalHits).toBe(2);
    await store.decrement('b');
    expect(store.store.get('b')).toBe(1);
    await store.reset('b');
    expect(store.store.has('b')).toBe(false);
  });

  it('slowDown delays and tokenBucket limits', async () => {
    const { port } = await serve((app) => {
      app.use('/slow', rateLimit.slowDown({ delayAfter: 1, delayMs: 50, windowMs: 60000 }));
      app.use(
        '/bucket',
        rateLimit.tokenBucket({ capacity: 1, refillRate: 1, refillPeriod: 60000 })
      );
      app.get('/slow', (ctx) => ctx.text('slow'));
      app.get('/bucket', (ctx) => ctx.text('bucket'));
    });
    await request(port, { path: '/slow' });
    const start = Date.now();
    await request(port, { path: '/slow' });
    expect(Date.now() - start).toBeGreaterThanOrEqual(40);
    expect((await request(port, { path: '/bucket' })).status).toBe(200);
    expect((await request(port, { path: '/bucket' })).status).toBe(429);
  });

  it('keeps defaults for options passed as undefined and rejects invalid numbers', async () => {
    const limiter = rateLimit({ max: undefined, windowMs: undefined });
    const bucket = rateLimit.tokenBucket({ capacity: undefined });
    const { port } = await serve((app) => {
      app.get('/limited', limiter, (ctx) => ctx.text('ok'));
      app.get('/bucket', bucket, (ctx) => ctx.text('ok'));
    });
    try {
      const res = await request(port, { path: '/limited' });
      expect(res.status).toBe(200);
      expect(res.headers['x-ratelimit-limit']).toBe('100');
      expect(Date.parse(res.headers['x-ratelimit-reset']) - Date.now()).toBeGreaterThan(60000);
      expect((await request(port, { path: '/bucket' })).status).toBe(200);
    } finally {
      limiter.cleanup();
      bucket.cleanup();
    }
    for (const bad of [{ windowMs: NaN }, { windowMs: 0 }, { windowMs: -1 }, { max: -1 }]) {
      expect(() => rateLimit(bad)).toThrow(TypeError);
    }
    expect(() => rateLimit.tokenBucket({ refillPeriod: 0 })).toThrow(TypeError);
  });

  it('uses X-Forwarded-For only when trustProxy is enabled', async () => {
    const trusted = await serve(
      (app) => {
        app.use(rateLimit({ max: 1, windowMs: 60000 }));
        app.get('/', (ctx) => ctx.json({ ip: ctx.ip(), ips: ctx.ips() }));
      },
      { settings: { trustProxy: true } }
    );
    const res = await request(trusted.port, {
      headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' },
    });
    expect(res.json()).toEqual({ ip: '203.0.113.7', ips: ['203.0.113.7', '10.0.0.1'] });
    expect(
      (await request(trusted.port, { headers: { 'x-forwarded-for': '198.51.100.9' } })).status
    ).toBe(200);

    const untrusted = await serve((app) => {
      app.use(rateLimit({ max: 1, windowMs: 60000 }));
      app.get('/', (ctx) => ctx.json({ ip: ctx.ip() }));
    });
    expect(
      (await request(untrusted.port, { headers: { 'x-forwarded-for': '203.0.113.7' } })).json().ip
    ).toBe('127.0.0.1');
    // Spoofing the header does not reset the limit
    expect(
      (await request(untrusted.port, { headers: { 'x-forwarded-for': '198.51.100.9' } })).status
    ).toBe(429);
  });
});

describe('redirects and cookies', () => {
  const redirectApp = (settings) =>
    serve(
      (app) => {
        app.get('/r', (ctx) =>
          ctx.redirect(ctx.query.to, ctx.query.status ? Number(ctx.query.status) : undefined)
        );
      },
      settings ? { settings } : {}
    );

  it('allows relative redirects', async () => {
    const { port } = await redirectApp();
    const res = await request(port, { path: `/r?to=${encodeURIComponent('/home?x=1')}` });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/home?x=1');
    expect(
      (await request(port, { path: `/r?to=${encodeURIComponent('/moved')}&status=301` })).status
    ).toBe(301);
  });

  it('blocks open redirects, including protocol-relative and backslash forms', async () => {
    const { port } = await redirectApp();
    for (const target of [
      'https://evil.example/',
      '//evil.example/x',
      '/\\evil.example',
      '\\\\evil.example',
      'javascript:alert(1)',
      ' JaVaScRiPt:alert(1)',
      'data:text/html,x',
    ]) {
      const res = await request(port, { path: `/r?to=${encodeURIComponent(target)}` });
      expect(res.status, target).toBe(500);
      expect(res.headers.location, target).toBeUndefined();
    }
  });

  it('allows redirects to the request host, e.g. upgrading to https', async () => {
    const { port } = await redirectApp();
    const res = await request(port, {
      path: `/r?to=${encodeURIComponent('https://shop.example/login')}`,
      headers: { host: 'shop.example' },
    });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('https://shop.example/login');
    const ipv6 = await request(port, {
      path: `/r?to=${encodeURIComponent('https://[::1]/x')}`,
      headers: { host: '[::1]:8080' },
    });
    expect(ipv6.status).toBe(302);
  });

  it('allows external redirects configured through settings (previously impossible)', async () => {
    const { port } = await redirectApp({
      allowedRedirectDomains: ['example.com', /^cdn\d\.example\.net$/],
    });
    expect(
      (await request(port, { path: `/r?to=${encodeURIComponent('https://example.com/a')}` }))
        .headers.location
    ).toBe('https://example.com/a');
    expect(
      (await request(port, { path: `/r?to=${encodeURIComponent('https://www.example.com/a')}` }))
        .status
    ).toBe(302);
    expect(
      (await request(port, { path: `/r?to=${encodeURIComponent('https://cdn1.example.net/')}` }))
        .status
    ).toBe(302);
    expect(
      (await request(port, { path: `/r?to=${encodeURIComponent('https://evilexample.com/')}` }))
        .status
    ).toBe(500);

    const open = await redirectApp({ allowOpenRedirects: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(
        (await request(open.port, { path: `/r?to=${encodeURIComponent('//anywhere.example/')}` }))
          .status
      ).toBe(302);
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects CRLF in redirect targets and cookies', async () => {
    const { port } = await serve((app) => {
      app.get('/redirect', (ctx) => ctx.redirect('/a\r\nSet-Cookie: x=1'));
      app.get('/cookie-value', (ctx) => ctx.setCookie('a', 'b\r\nX: y').text('x'));
      app.get('/cookie-path', (ctx) => ctx.setCookie('a', 'b', { path: '/\r\nX: y' }).text('x'));
      app.get('/cookie-name', (ctx) => ctx.setCookie('a b', 'c').text('x'));
    });
    for (const path of ['/redirect', '/cookie-value', '/cookie-path', '/cookie-name']) {
      const res = await request(port, { path });
      expect(res.status, path).toBe(500);
      expect(res.headers['set-cookie'], path).toBeUndefined();
    }
  });

  it('sets and parses cookies safely', async () => {
    const { port } = await serve((app) => {
      app.get('/set', (ctx) =>
        ctx
          .setCookie('session', 'a b=c', {
            httpOnly: true,
            secure: true,
            sameSite: 'strict',
            maxAge: 999,
            path: '/',
            domain: 'example.com',
          })
          .clearCookie('old')
          .text('ok')
      );
      app.get('/read', (ctx) => ctx.json(ctx.cookies));
    });
    const set = await request(port, { path: '/set' });
    expect(set.headers['set-cookie'][0]).toBe(
      'session=a%20b%3Dc; Domain=example.com; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict'
    );
    expect(set.headers['set-cookie'][1]).toBe(
      'old=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0'
    );
    const read = await request(port, {
      path: '/read',
      headers: { cookie: 'a=1; b=x%3Dy=z; flag; bad=%E0%A4%A' },
    });
    expect(read.json()).toEqual({ a: '1', b: 'x=y=z', flag: true, bad: '%E0%A4%A' });
  });
});
