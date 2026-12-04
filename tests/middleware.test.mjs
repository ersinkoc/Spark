import { describe, it, expect } from 'vitest';
import zlib from 'node:zlib';
import { Writable } from 'node:stream';
import { spark, serve, request, delay, createApp } from './helpers.mjs';

const { compression, cache, logger, healthCheck, metrics } = spark;
const bigJson = { data: 'x'.repeat(5000) };

describe('compression', () => {
  const compressedApp = (options) =>
    serve((app) => {
      app.use(compression(options));
      app.get('/big', (ctx) => ctx.json(bigJson));
      app.get('/small', (ctx) => ctx.json({ a: 1 }));
      app.get('/png', (ctx) => ctx.set('Content-Type', 'image/png').send(Buffer.alloc(5000)));
      app.get('/empty', (ctx) => ctx.status(204).end());
    });

  it('compresses GET responses by their Content-Type (previously never compressed)', async () => {
    const { port } = await compressedApp();
    const gzip = await request(port, { path: '/big', headers: { 'accept-encoding': 'gzip' } });
    expect(gzip.headers['content-encoding']).toBe('gzip');
    expect(gzip.headers.vary).toBe('Accept-Encoding');
    expect(Number(gzip.headers['content-length'])).toBe(gzip.body.length);
    expect(JSON.parse(zlib.gunzipSync(gzip.body))).toEqual(bigJson);

    const br = await request(port, {
      path: '/big',
      headers: { 'accept-encoding': 'gzip, deflate, br' },
    });
    expect(br.headers['content-encoding']).toBe('br');
    expect(JSON.parse(zlib.brotliDecompressSync(br.body))).toEqual(bigJson);

    const deflate = await request(port, {
      path: '/big',
      headers: { 'accept-encoding': 'deflate, br;q=0' },
    });
    expect(deflate.headers['content-encoding']).toBe('deflate');
    expect(JSON.parse(zlib.inflateSync(deflate.body))).toEqual(bigJson);
  });

  it('leaves small, binary, empty and unaccepted responses alone', async () => {
    const { port } = await compressedApp();
    expect(
      (await request(port, { path: '/small', headers: { 'accept-encoding': 'gzip' } })).headers[
        'content-encoding'
      ]
    ).toBeUndefined();
    expect(
      (await request(port, { path: '/png', headers: { 'accept-encoding': 'gzip' } })).headers[
        'content-encoding'
      ]
    ).toBeUndefined();
    expect(
      (await request(port, { path: '/empty', headers: { 'accept-encoding': 'gzip' } })).status
    ).toBe(204);
    const plain = await request(port, { path: '/big' });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers.vary).toBe('Accept-Encoding');
    expect(plain.json()).toEqual(bigJson);
  });

  it('gzip()/deflate()/brotli() only produce their own encoding', async () => {
    const { port } = await serve((app) => {
      app.use('/g', compression.gzip());
      app.use('/d', compression.deflate());
      app.use('/b', compression.brotli({ threshold: 0 }));
      app.get('/*', (ctx) => ctx.json(bigJson));
    });
    const headers = { 'accept-encoding': 'br, gzip, deflate' };
    expect((await request(port, { path: '/g', headers })).headers['content-encoding']).toBe('gzip');
    expect((await request(port, { path: '/d', headers })).headers['content-encoding']).toBe(
      'deflate'
    );
    expect((await request(port, { path: '/b', headers })).headers['content-encoding']).toBe('br');
    expect(
      (await request(port, { path: '/g', headers: { 'accept-encoding': 'br' } })).headers[
        'content-encoding'
      ]
    ).toBeUndefined();
  });

  it('keeps Vary: Origin from CORS when adding Accept-Encoding', async () => {
    const { port } = await serve((app) => {
      app.use(spark.cors({ origin: ['https://a.example'] }));
      app.use(compression());
      app.get('/big', (ctx) => ctx.json(bigJson));
    });
    const res = await request(port, {
      path: '/big',
      headers: { origin: 'https://a.example', 'accept-encoding': 'gzip' },
    });
    expect(res.headers.vary).toBe('Origin, Accept-Encoding');
  });
});

describe('cache middleware', () => {
  it('caches successful GET responses (previously cached nothing)', async () => {
    let calls = 0;
    const { port } = await serve((app) => {
      app.use(cache({ maxAge: 60 }));
      app.get('/data', (ctx) => {
        calls++;
        ctx.json({ calls });
      });
      app.get('/private', (ctx) => {
        calls++;
        ctx.setCookie('s', '1').json({ calls });
      });
    });
    const miss = await request(port, { path: '/data' });
    expect(miss.headers['x-cache']).toBe('MISS');
    expect(miss.headers['cache-control']).toBe('public, max-age=60');
    const hit = await request(port, { path: '/data' });
    expect(hit.headers['x-cache']).toBe('HIT');
    expect(hit.headers['content-type']).toBe('application/json');
    expect(hit.json()).toEqual({ calls: 1 });
    expect(
      (await request(port, { path: '/data', headers: { authorization: 'Bearer x' } })).json()
    ).toEqual({ calls: 2 });
    expect(
      (await request(port, { path: '/data', headers: { 'cache-control': 'no-cache' } })).json()
    ).toEqual({ calls: 3 });
    // Responses that set cookies are never cached
    await request(port, { path: '/private' });
    expect((await request(port, { path: '/private' })).headers['x-cache']).toBeUndefined();
  });

  it('bounds the default store', () => {
    const store = new cache.MemoryCacheStore(2);
    store.set('a', { expires: Date.now() + 1000 });
    store.set('b', { expires: Date.now() + 1000 });
    store.set('c', { expires: Date.now() + 1000 });
    expect(store.size()).toBe(2);
    expect(store.get('a')).toBeNull();
    store.set('old', { expires: Date.now() - 1 });
    expect(store.get('old')).toBeNull();
    store.clear();
    expect(store.size()).toBe(0);
  });
});

describe('logger', () => {
  it('fills hyphenated tokens in the default format (previously printed "--time ms")', async () => {
    const lines = [];
    const stream = new Writable({
      write(chunk, enc, cb) {
        lines.push(chunk.toString());
        cb();
      },
    });
    const { port } = await serve((app) => {
      app.use(logger({ stream }));
      app.use(logger.morgan('tiny', { stream }));
      app.get('/x', (ctx) => ctx.text('ok'));
    });
    await request(port, { path: '/x' });
    expect(lines.find((l) => / ms\n$/.test(l) && !l.includes(' - '))).toMatch(
      /^GET \/x 200 \d+ ms\n$/
    );
    expect(lines.find((l) => l.includes(' - '))).toMatch(/^GET \/x 200 - - \d+ ms\n$/);
  });

  it('logs method, url, status and the response length', async () => {
    const lines = [];
    const stream = new Writable({
      write(chunk, enc, cb) {
        lines.push(chunk.toString());
        cb();
      },
    });
    const { port } = await serve((app) => {
      app.use(logger({ stream, format: ':method :url :status :content-length' }));
      app.use(logger.structuredLogger({ stream }));
      app.post('/x', (ctx) => ctx.set('Content-Length', 2).text('ok'));
    });
    await request(port, {
      method: 'POST',
      path: '/x?y=1',
      headers: { 'content-length': 5 },
      body: 'hello',
    });
    expect(lines.find((l) => l.startsWith('POST'))).toBe('POST /x?y=1 200 2\n');
    expect(JSON.parse(lines.find((l) => l.startsWith('{')))).toMatchObject({
      method: 'POST',
      status: 200,
    });
  });
});

describe('health and metrics', () => {
  it('serves health checks with custom checks and clears their timers', async () => {
    const { port } = await serve((app) => {
      app.use(
        healthCheck({
          includeDetails: true,
          checks: {
            uptime: true,
            memory: false,
            cpu: false,
            disk: true,
            custom: [
              healthCheck.createCustomCheck('db', async () => ({
                status: 'healthy',
                value: 'up',
                latency: 1,
              })),
              healthCheck.createCustomCheck('slow', () => delay(200)),
              healthCheck.createCustomCheck('broken', () => {
                throw new Error('down');
              }),
            ],
          },
          timeout: 50,
        })
      );
    });
    const before = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
    const res = await request(port, { path: '/_health' });
    expect(res.status).toBe(503);
    const body = res.json();
    expect(body.checks.find((c) => c.name === 'db')).toEqual({
      name: 'db',
      status: 'healthy',
      value: 'up',
      latency: 1,
    });
    expect(body.checks.find((c) => c.name === 'slow')).toMatchObject({
      status: 'unhealthy',
      error: 'Health check timeout',
    });
    expect(body.checks.find((c) => c.name === 'broken')).toMatchObject({
      status: 'unhealthy',
      error: 'down',
    });
    expect(body.details.uptime.formatted).toBeDefined();
    expect((await request(port, { method: 'POST', path: '/_health' })).status).toBe(405);
    await delay(250);
    expect(
      process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length
    ).toBeLessThanOrEqual(before);
  });

  it('treats an undefined timeout as the default and Infinity as no timeout', async () => {
    const slow = { name: 'slow', check: () => delay(30).then(() => ({ status: 'healthy' })) };
    const checks = { uptime: true, memory: false, cpu: false, disk: false, custom: [slow] };
    const { port } = await serve((app) => {
      app.use(healthCheck({ path: '/default', checks, timeout: undefined }));
      app.use(healthCheck({ path: '/never', checks, timeout: Infinity }));
    });
    expect((await request(port, { path: '/default' })).status).toBe(200);
    expect((await request(port, { path: '/never' })).status).toBe(200);
    for (const timeout of [NaN, 0, -1, 'soon']) {
      expect(() => healthCheck({ timeout })).toThrow(TypeError);
    }
  });

  it('collects metrics and caps distinct paths', async () => {
    const collector = metrics.createCollector();
    collector.stop();
    const { port } = await serve((app) => {
      app.use(metrics({ customCollector: collector }));
      app.get('/users/:id', (ctx) => ctx.json({}));
    });
    await request(port, { path: '/users/1' });
    await request(port, { path: '/users/2' });
    await request(port, { path: '/nope' });
    const data = (await request(port, { path: '/_metrics' })).json();
    expect(data.requests.byPath).toEqual({ '/users/:id': 2, '/nope': 1 });
    expect(data.errors.byStatus).toEqual({ 404: 1 });
    expect((await request(port, { method: 'POST', path: '/_metrics' })).status).toBe(405);
    for (let i = 0; i < 1100; i++) collector.recordRequest('GET', `/p${i}x`, 404, 1);
    expect(Object.keys(collector.getMetrics().requests.byPath).length).toBeLessThanOrEqual(1001);
    expect(collector.getMetrics().requests.byPath['(other)']).toBeGreaterThan(0);
  });
});

describe('app.middleware helpers', () => {
  it('basicAuth checks users in constant time and supports verify()', async () => {
    const app = createApp();
    app.use('/users', app.middleware.basicAuth({ users: { admin: 'secret' } }));
    app.use('/verify', app.middleware.basicAuth({ verify: (u, p) => u === 'v' && p === 'p' }));
    app.get('/users', (ctx) => ctx.json(ctx.user));
    app.get('/verify', (ctx) => ctx.json(ctx.user));
    const { listen } = await import('./helpers.mjs');
    const port = await listen(app);
    const auth = (u, p) => ({
      authorization: `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`,
    });
    expect(
      (await request(port, { path: '/users', headers: auth('admin', 'secret') })).json()
    ).toEqual({ username: 'admin' });
    expect((await request(port, { path: '/users', headers: auth('admin', 'wrong') })).status).toBe(
      401
    );
    expect(
      (await request(port, { path: '/users', headers: auth('constructor', 'x') })).status
    ).toBe(401);
    expect((await request(port, { path: '/users' })).headers['www-authenticate']).toBe(
      'Basic realm="Secure Area"'
    );
    expect((await request(port, { path: '/verify', headers: auth('v', 'p') })).json()).toEqual({
      username: 'v',
    });
  });

  it('timeout, conditional, unless, compose and errorHandler helpers', async () => {
    const app = createApp();
    const m = app.middleware;
    const tag = (name) => (ctx, next) => {
      ctx.state.tags = (ctx.state.tags || []).concat(name);
      return next();
    };
    app.use('/slow', m.timeout(30));
    app.use(m.conditional((ctx) => ctx.query.c === '1', tag('conditional')));
    app.use(m.unless((ctx) => ctx.query.u === '1', tag('unless')));
    app.use(m.compose(tag('a'), tag('b')));
    app.use(
      '/caught',
      m.errorHandler((error, ctx) => ctx.status(422).json({ handled: error.message }))
    );
    app.get('/slow', () => delay(100));
    app.get('/tags', (ctx) => ctx.json(ctx.state.tags));
    app.get('/caught', () => {
      throw new Error('boom');
    });
    const { listen } = await import('./helpers.mjs');
    const port = await listen(app);
    expect((await request(port, { path: '/slow' })).status).toBe(408);
    expect((await request(port, { path: '/tags?c=1' })).json()).toEqual([
      'conditional',
      'unless',
      'a',
      'b',
    ]);
    expect((await request(port, { path: '/tags?u=1' })).json()).toEqual(['a', 'b']);
  });

  it('exposes body parser shortcuts', () => {
    const app = new spark.Spark();
    for (const name of [
      'json',
      'urlencoded',
      'raw',
      'text',
      'gzip',
      'deflate',
      'brotli',
      'cors',
      'static',
      'session',
      'rateLimit',
      'security',
      'logger',
      'helmet',
      'bodyParser',
      'compression',
      'cache',
      'skipIf',
    ]) {
      expect(typeof app.middleware[name], name).toBe('function');
    }
  });
});
