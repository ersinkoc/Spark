import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { spark, require, serve, request } from './helpers.mjs';

describe('package entry', () => {
  it('exports the documented API and a version matching package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(spark.version).toBe(pkg.version);
    expect(spark.default).toBe(spark);
    expect(spark.App).toBe(spark.Spark);
    expect(new spark.Spark()).toBeInstanceOf(spark.Application);
    expect(spark.middleware.helmet).toBe(spark.security);
    expect(spark.middleware.static).toBe(spark.static);
    expect(spark.csrf).toBe(spark.security.csrf);
    expect(Object.keys(spark.utils)).toEqual(['ContextPool', 'RegexValidator', 'SafeRegexCache']);
  });

  it('exposes every export as an ESM named import (previously only five names)', () => {
    const entry = new URL('../src/index.js', import.meta.url).href;
    const out = execFileSync(process.execPath, [
      '--input-type=module',
      '-e',
      `import * as m from ${JSON.stringify(entry)}; import { bodyParser, cors, rateLimit, session, security, Router, Spark } from ${JSON.stringify(entry)};
       console.log(JSON.stringify({ n: Object.keys(m).length, ok: [bodyParser, cors, rateLimit, session, security, Router, Spark].every(f => typeof f === 'function') }));`,
    ]).toString();
    const result = JSON.parse(out);
    expect(result.ok).toBe(true);
    expect(result.n).toBeGreaterThanOrEqual(Object.keys(spark).length);
  });
});

describe('README examples', () => {
  it('Basic API', async () => {
    const { port } = await serve((app) => {
      app.get('/users', (ctx) => {
        ctx.json([
          { id: 1, name: 'John Doe' },
          { id: 2, name: 'Jane Smith' },
        ]);
      });
      app.get('/users/:id', (ctx) => {
        const { id } = ctx.params;
        ctx.json({ id, name: `User ${id}` });
      });
    });
    expect((await request(port, { path: '/users' })).json()).toHaveLength(2);
    expect((await request(port, { path: '/users/5' })).json()).toEqual({ id: '5', name: 'User 5' });
  });

  it('With Middleware', async () => {
    const { middleware } = spark;
    const { port } = await serve((app) => {
      app.use(middleware.cors({ origin: 'https://example.com' }));
      const auth = (ctx, next) => {
        const token = ctx.get('Authorization');
        if (!token || token !== 'Bearer valid-token') {
          return ctx.status(401).json({ error: 'Unauthorized' });
        }
        return next();
      };
      app.get('/protected', auth, (ctx) => ctx.json({ message: 'This is a protected route.' }));
    });
    expect((await request(port, { path: '/protected' })).status).toBe(401);
    const ok = await request(port, {
      path: '/protected',
      headers: { authorization: 'Bearer valid-token' },
    });
    expect(ok.json()).toEqual({ message: 'This is a protected route.' });
    expect(ok.headers['access-control-allow-origin']).toBe('https://example.com');
  });

  it('E-commerce API with sessions', async () => {
    const { Router, session, bodyParser } = spark;
    const users = { 'a@b.c': { id: 9, password: 'pw' } };
    const requireAuth = (ctx, next) =>
      ctx.session.userId ? next() : ctx.status(401).json({ error: 'login' });
    const { port } = await serve((app) => {
      const api = new Router();
      app.use(bodyParser());
      app.use(
        session({
          secret: 'your-secret-key',
          saveUninitialized: true,
          cookie: { maxAge: 24 * 60 * 60 * 1000, httpOnly: true, secure: false },
        })
      );
      api.post('/auth/login', (ctx) => {
        const { email, password } = ctx.body;
        const user = users[email];
        if (user && user.password === password) {
          ctx.session.userId = user.id;
          ctx.json({ success: true });
        } else {
          ctx.status(401).json({ error: 'Invalid credentials' });
        }
      });
      api.get('/orders', requireAuth, (ctx) =>
        ctx.json({ orders: [], userId: ctx.session.userId })
      );
      app.use('/api', api.routes());
    });
    const login = await request(port, {
      method: 'POST',
      path: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.c', password: 'pw' }),
    });
    expect(login.json()).toEqual({ success: true });
    const setCookie = login.headers['set-cookie'][0];
    expect(setCookie).toMatch(/Max-Age=86400; HttpOnly; SameSite=Lax/);
    const cookie = setCookie.split(';')[0];
    expect((await request(port, { path: '/api/orders', headers: { cookie } })).json()).toEqual({
      orders: [],
      userId: 9,
    });
    expect((await request(port, { path: '/api/orders' })).status).toBe(401);
  });
});

describe('context', () => {
  it('reads request details', async () => {
    const { port } = await serve((app) =>
      app.get('/info', (ctx) =>
        ctx.json({
          query: ctx.query,
          type: ctx.type(),
          charset: ctx.charset(),
          length: ctx.length(),
          is: [ctx.is('json'), ctx.is('html')],
          accepts: [ctx.accepts('application/json'), ctx.accepts(['text/html'])],
          host: [ctx.host(), ctx.hostname(), ctx.port(), ctx.subdomains()],
          protocol: ctx.protocol(),
          secure: Boolean(ctx.secure()),
          xhr: ctx.xhr(),
          fresh: ctx.fresh(),
          stale: ctx.stale(),
          string: String(ctx),
          json: Object.keys(ctx.toJSON()),
        })
      )
    );
    const res = await request(port, {
      path: '/info?a=1&a=2&b=x',
      headers: {
        host: 'api.shop.example.com:8080',
        'content-type': 'application/json; charset=utf-8',
        accept: 'application/json',
        'x-requested-with': 'XMLHttpRequest',
        'content-length': 0,
      },
    });
    expect(res.json()).toEqual({
      query: { a: ['1', '2'], b: 'x' },
      type: 'application/json',
      charset: 'utf-8',
      length: 0,
      is: [true, false],
      accepts: ['application/json', false],
      host: ['api.shop.example.com:8080', 'api.shop.example.com', 8080, ['shop', 'api']],
      protocol: 'http',
      secure: false,
      xhr: true,
      fresh: false,
      stale: true,
      string: 'GET /info?a=1&a=2&b=x',
      json: [
        'method',
        'url',
        'path',
        'query',
        'params',
        'headers',
        'cookies',
        'statusCode',
        'responded',
      ],
    });
  });

  it('fresh() compares conditional headers with the response validators (previously true for every GET)', async () => {
    const { port } = await serve((app) =>
      app.get('/doc', (ctx) => {
        ctx.set('ETag', '"v1"');
        ctx.set('Last-Modified', new Date(Date.UTC(2020, 0, 1)).toUTCString());
        if (ctx.fresh()) return ctx.status(304).end();
        return ctx.text('body');
      })
    );
    const status = async (headers) => (await request(port, { path: '/doc', headers })).status;
    expect(await status({})).toBe(200);
    expect(await status({ 'if-none-match': '"v0"' })).toBe(200);
    expect(await status({ 'if-none-match': 'W/"v1"' })).toBe(304);
    expect(await status({ 'if-none-match': '"v1"', 'cache-control': 'no-cache' })).toBe(200);
    expect(
      await status({ 'if-modified-since': new Date(Date.UTC(2021, 0, 1)).toUTCString() })
    ).toBe(304);
    expect(
      await status({ 'if-modified-since': new Date(Date.UTC(2019, 0, 1)).toUTCString() })
    ).toBe(200);
  });

  it('negotiates media types with q-values, wildcards and shorthands (previously substring matching)', async () => {
    const { port } = await serve((app) => {
      app.get('/a', (ctx) => ctx.json(ctx.accepts(['text/html', 'application/json'])));
      app.post('/is', (ctx) =>
        ctx.json([ctx.is('json'), ctx.is('text/*'), ctx.is('application/json')])
      );
    });
    const accepts = async (accept) =>
      (await request(port, { path: '/a', headers: accept ? { accept } : {} })).json();
    expect(await accepts('text/html;q=0.1, application/json')).toBe('application/json');
    expect(await accepts('text/*')).toBe('text/html');
    expect(await accepts('application/json;q=0, image/*')).toBe(false);
    expect(await accepts()).toBe('text/html');
    const is = async (type) =>
      (
        await request(port, {
          method: 'POST',
          path: '/is',
          headers: { 'content-type': type },
          body: 'x',
        })
      ).json();
    expect(await is('APPLICATION/JSON; charset=utf-8')).toEqual([true, false, true]);
    expect(await is('application/jsonp')).toEqual([false, false, false]);
    expect(await is('text/plain')).toEqual([false, true, false]);
  });

  it('validates status codes and header names', async () => {
    const { port } = await serve((app) => {
      app.get('/status', (ctx) => ctx.status(String(ctx.query.code)).text('x'));
      app.get('/header', (ctx) => ctx.set('Bad Header', 'x').text('x'));
      app.get('/long', (ctx) => ctx.set('X-Long', 'a'.repeat(9000)).text('x'));
      app.get('/headers', (ctx) => {
        ctx.setHeader('X-A', 1).set('X-B', 'b').removeHeader('X-B');
        ctx.json({ a: ctx.getHeader('x-a'), b: ctx.getHeader('x-b') ?? null });
      });
    });
    expect((await request(port, { path: '/status?code=201' })).status).toBe(201);
    for (const path of ['/status?code=20x', '/status?code=99', '/header', '/long']) {
      expect((await request(port, { path })).status, path).toBe(500);
    }
    expect((await request(port, { path: '/headers' })).json()).toEqual({ a: '1', b: null });
  });

  it('converts cookie maxAge from milliseconds to Max-Age seconds (previously sent as seconds)', async () => {
    const { port } = await serve((app) =>
      app.get('/c', (ctx) =>
        ctx.setCookie('x', 'y', { maxAge: 3600000, sameSite: 'none' }).text('ok')
      )
    );
    expect((await request(port, { path: '/c' })).headers['set-cookie'][0]).toBe(
      'x=y; Max-Age=3600; SameSite=None'
    );
  });

  it('keeps a cookie named __proto__ and does not inherit Object.prototype names', async () => {
    const { port } = await serve((app) =>
      app.get('/c', (ctx) =>
        ctx.json({
          own: Object.hasOwn(ctx.cookies, '__proto__'),
          proto: ctx.cookies['__proto__'],
          toString: typeof ctx.cookies.toString,
          keys: Object.keys(ctx.cookies),
          polluted: Object.hasOwn(Object.prototype, 'a'),
        })
      )
    );
    const res = await request(port, {
      path: '/c',
      headers: { cookie: '__proto__=x; constructor=y; a=1' },
    });
    expect(res.json()).toEqual({
      own: true,
      proto: 'x',
      toString: 'undefined',
      keys: ['__proto__', 'constructor', 'a'],
      polluted: false,
    });
  });

  it('ctx.stream() pipes readable streams and skips the body for HEAD', async () => {
    const { port } = await serve((app) =>
      app.get('/s', (ctx) => {
        ctx.set('Content-Type', 'text/plain');
        return ctx.stream(Readable.from(['a', 'b', 'c']));
      })
    );
    expect((await request(port, { path: '/s' })).text).toBe('abc');
    const head = await request(port, { method: 'HEAD', path: '/s' });
    expect([head.status, head.body.length]).toEqual([200, 0]);
  });

  it('ContextPool reuses contexts', () => {
    const pool = new spark.utils.ContextPool(1);
    const req = { url: '/a?b=1', method: 'get', headers: { host: 'x', cookie: 'c=1' } };
    const ctx = pool.acquire(req, {}, null);
    expect(ctx.path).toBe('/a');
    pool.release(ctx);
    const again = pool.acquire({ ...req, url: '/z' }, {}, null);
    expect(again).toBe(ctx);
    expect(again.path).toBe('/z');
    expect(pool.getStats()).toMatchObject({ created: 1, reused: 1 });
    pool.resize(0);
    pool.clear();
  });

  it('Context can be loaded on its own', () => {
    const Context = require('../src/core/context.js');
    expect(Context).toBe(spark.Context);
  });
});
