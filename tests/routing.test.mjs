import { describe, it, expect } from 'vitest';
import { spark, serve, request } from './helpers.mjs';

const { Router } = spark;

describe('routing', () => {
  it('matches named params and decodes them', async () => {
    const { port } = await serve((app) => {
      app.get('/users/:id/posts/:postId', (ctx) => ctx.json(ctx.params));
    });
    const res = await request(port, { path: '/users/42/posts/hello%20world' });
    expect(res.status).toBe(200);
    expect(res.json()).toEqual({ id: '42', postId: 'hello world' });
  });

  it('answers 400 (not 500) for malformed percent-encoding in a param', async () => {
    const { port, app } = await serve((app) => {
      app.get('/users/:id', (ctx) => ctx.json(ctx.params));
    });
    const res = await request(port, { path: '/users/%E0%A4%A' });
    expect(res.status).toBe(400);
    expect(res.json()).toMatchObject({ status: 400, code: 'INVALID_URL_ENCODING' });
    expect(app.errors).toHaveLength(1);
  });

  it('matches optional params with and without the segment (previously never matched)', async () => {
    const { port } = await serve((app) => {
      app.get('/posts/:id?', (ctx) => ctx.json({ id: ctx.params.id ?? null }));
    });
    expect((await request(port, { path: '/posts/5' })).json()).toEqual({ id: '5' });
    expect((await request(port, { path: '/posts' })).json()).toEqual({ id: null });
    expect((await request(port, { path: '/posts/' })).json()).toEqual({ id: null });
    expect((await request(port, { path: '/posts/5/6' })).status).toBe(404);
    expect(Router.pathToRegExp('/posts/:id?').keys).toEqual([{ name: 'id', optional: true }]);
  });

  it('assigns params in path order when a wildcard comes first (previously swapped)', async () => {
    const { port } = await serve((app) => {
      app.get('/files/*/v/:id', (ctx) => ctx.json(ctx.params));
    });
    expect((await request(port, { path: '/files/a/b/v/3' })).json()).toEqual({
      wild: 'a/b',
      id: '3',
    });
  });

  it('splits params separated by - . or : (previously one param named "from-:to")', async () => {
    const { port } = await serve((app) => {
      app.get('/flights/:from-:to', (ctx) => ctx.json(ctx.params));
      app.get('/files/:file.:ext', (ctx) => ctx.json(ctx.params));
    });
    expect((await request(port, { path: '/flights/LAX-SFO' })).json()).toEqual({
      from: 'LAX',
      to: 'SFO',
    });
    expect((await request(port, { path: '/files/a.tar.gz' })).json()).toEqual({
      file: 'a',
      ext: 'tar.gz',
    });
    expect((await request(port, { path: '/files/readme' })).status).toBe(404);
  });

  it('matches several params in one segment in linear time, with the same splits', async () => {
    const { port } = await serve((app) => {
      app.get('/d/:year-:month-:day', (ctx) => ctx.json(ctx.params));
      app.get('/f/:file.:ext', (ctx) => ctx.json(ctx.params));
    });
    expect((await request(port, { path: '/d/2026-12-03' })).json()).toEqual({
      year: '2026',
      month: '12',
      day: '03',
    });
    // The lazy split is kept: the shortest first value that lets the rest match
    expect((await request(port, { path: '/f/.env.local' })).json()).toEqual({
      file: '.env',
      ext: 'local',
    });
    expect((await request(port, { path: '/f/a%2Eb.c' })).json()).toEqual({
      file: 'a.b',
      ext: 'c',
    });

    // A path of separators that does not match used to backtrack for seconds
    const start = Date.now();
    const res = await request(port, { path: `/d/${'-'.repeat(8000)}/x` });
    expect(res.status).toBe(404);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('captures wildcards', async () => {
    const { port } = await serve((app) => {
      app.get('/files/*', (ctx) => ctx.json(ctx.params));
    });
    expect((await request(port, { path: '/files/a/b/c.txt' })).json()).toEqual({
      wild: 'a/b/c.txt',
    });
  });

  it('treats regex characters in paths literally', async () => {
    const { port } = await serve((app) => {
      app.get('/a.b', (ctx) => ctx.text('dot'));
    });
    expect((await request(port, { path: '/a.b' })).status).toBe(200);
    expect((await request(port, { path: '/aXb' })).status).toBe(404);
  });

  it('ignores a trailing slash by default, in the route or the request', async () => {
    const { port } = await serve((app) => {
      app.get('/plain', (ctx) => ctx.text('plain'));
      app.get('/slashed/', (ctx) => ctx.text('slashed'));
    });
    for (const path of ['/plain', '/plain/', '/slashed', '/slashed/']) {
      expect((await request(port, { path })).status, path).toBe(200);
    }
  });

  it('honours strict and caseSensitive router options', async () => {
    const router = new Router({ strict: true, caseSensitive: true });
    router.get('/Exact', (ctx) => ctx.text('ok'));
    const { port } = await serve((app) => app.use(router));
    expect((await request(port, { path: '/Exact' })).status).toBe(200);
    expect((await request(port, { path: '/Exact/' })).status).toBe(404);
    expect((await request(port, { path: '/exact' })).status).toBe(404);
  });

  it('is case-insensitive by default', async () => {
    const { port } = await serve((app) => app.get('/Users', (ctx) => ctx.text('ok')));
    expect((await request(port, { path: '/users' })).status).toBe(200);
  });

  it('answers HEAD with GET handlers and no body', async () => {
    const { port } = await serve((app) => app.get('/h', (ctx) => ctx.json({ hello: 'world' })));
    const res = await request(port, { method: 'HEAD', path: '/h' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/json');
    expect(res.body.length).toBe(0);
  });

  it('prefers explicit HEAD handlers', async () => {
    const { port } = await serve((app) => {
      app.head('/h', (ctx) => ctx.set('X-Head', '1').end());
      app.get('/h', (ctx) => ctx.text('get'));
    });
    const res = await request(port, { method: 'HEAD', path: '/h' });
    expect(res.headers['x-head']).toBe('1');
  });

  it('returns 404 for unknown paths and unregistered methods', async () => {
    const { port } = await serve((app) => app.post('/only-post', (ctx) => ctx.json({})));
    expect((await request(port, { path: '/nope' })).status).toBe(404);
    const res = await request(port, { path: '/only-post' });
    expect(res.status).toBe(404);
    expect(res.json()).toEqual({ error: 'Not Found' });
  });

  it('dispatches each method to its own handler', async () => {
    const { port } = await serve((app) => {
      for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
        app[method]('/m', (ctx) => ctx.text(method));
      }
    });
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await request(port, { method, path: '/m' })).text).toBe(method.toLowerCase());
    }
  });

  it('app.all() handles any method, including uncommon ones', async () => {
    const { port } = await serve((app) => app.all('/any', (ctx) => ctx.text(ctx.method)));
    expect((await request(port, { method: 'PUT', path: '/any' })).text).toBe('PUT');
    expect((await request(port, { method: 'PURGE', path: '/any' })).text).toBe('PURGE');
  });

  it('app.options() and router.options() register OPTIONS routes', async () => {
    const router = new Router();
    router.options('/r', (ctx) => ctx.status(204).set('Allow', 'GET').end());
    const { port, app } = await serve((app) => {
      app.options('/a', (ctx) => ctx.status(204).set('Allow', 'POST').end());
      app.use(router);
    });
    expect(app.options.port).toBeDefined();
    expect((await request(port, { method: 'OPTIONS', path: '/a' })).headers.allow).toBe('POST');
    expect((await request(port, { method: 'OPTIONS', path: '/r' })).headers.allow).toBe('GET');
    expect(router.options.strict).toBe(false);
  });

  it('runs multiple handlers in order through next()', async () => {
    const { port } = await serve((app) => {
      app.get(
        '/chain',
        (ctx, next) => {
          ctx.state.steps = ['a'];
          return next();
        },
        async (ctx, next) => {
          ctx.state.steps.push('b');
          await next();
        },
        (ctx) => ctx.json(ctx.state.steps.concat('c'))
      );
    });
    expect((await request(port, { path: '/chain' })).json()).toEqual(['a', 'b', 'c']);
  });

  it('router.get() returns the router so registrations can be chained', async () => {
    const router = new Router();
    router
      .get('/a', (ctx) => ctx.text('a'))
      .get('/b', (ctx) => ctx.text('b'))
      .post('/c', (ctx) => ctx.text('c'));
    const { port } = await serve((app) => app.use(router.routes()));
    expect((await request(port, { path: '/b' })).text).toBe('b');
    expect((await request(port, { method: 'POST', path: '/c' })).text).toBe('c');
  });

  it('router.use() middleware does not break later routes', async () => {
    const router = new Router();
    router.use((ctx, next) => {
      ctx.set('X-Mw', '1');
      return next();
    });
    router.get('/users', (ctx) => ctx.json({ users: [] }));
    const { port } = await serve((app) => app.use(router.routes()));
    const res = await request(port, { path: '/users' });
    expect(res.status).toBe(200);
    expect(res.headers['x-mw']).toBe('1');
  });

  it('router.use(path, mw) strips the prefix for the middleware only', async () => {
    const router = new Router();
    const seen = [];
    router.use('/api', (ctx, next) => {
      seen.push(ctx.path);
      return next();
    });
    router.get('/api/users', (ctx) => ctx.json({ path: ctx.path }));
    const { port } = await serve((app) => app.use(router));
    const res = await request(port, { path: '/api/users' });
    expect(res.json()).toEqual({ path: '/api/users' });
    expect(seen).toEqual(['/users']);
    // '/apiary' is not under '/api'
    expect((await request(port, { path: '/apiary' })).status).toBe(404);
    expect(seen).toEqual(['/users']);
  });

  it('app.use(prefix, fn) matches whole path segments only', async () => {
    const { port } = await serve((app) => {
      app.use('/api', (ctx) => ctx.json({ mounted: ctx.path, mountpath: ctx.mountpath }));
      app.get('/apiary', (ctx) => ctx.json({ apiary: true }));
    });
    expect((await request(port, { path: '/api' })).json()).toEqual({
      mounted: '/',
      mountpath: '/api',
    });
    expect((await request(port, { path: '/api/x/y' })).json()).toEqual({
      mounted: '/x/y',
      mountpath: '/api',
    });
    expect((await request(port, { path: '/apiary' })).json()).toEqual({ apiary: true });
  });

  it('mounted middleware that calls next() lets later middleware see the full path', async () => {
    const { port } = await serve((app) => {
      app.use('/api/', (ctx, next) => next());
      app.get('/api/users', (ctx) =>
        ctx.json({ path: ctx.path, mountpath: ctx.mountpath ?? null })
      );
    });
    expect((await request(port, { path: '/api/users' })).json()).toEqual({
      path: '/api/users',
      mountpath: null,
    });
  });

  it('mounts routers under a prefix (README pattern)', async () => {
    const api = new Router();
    api.get('/orders', (ctx) => ctx.json({ orders: [], path: ctx.path }));
    const { port } = await serve((app) => {
      app.use('/api', api.routes());
      app.use('/v2', api);
    });
    expect((await request(port, { path: '/api/orders' })).json()).toEqual({
      orders: [],
      path: '/orders',
    });
    expect((await request(port, { path: '/v2/orders' })).status).toBe(200);
    expect((await request(port, { path: '/orders' })).status).toBe(404);
  });

  it('supports router.group(), router.version() and router.mount()', async () => {
    const router = new Router();
    router.group('/admin', (admin) => admin.get('/stats', (ctx) => ctx.json({ stats: true })));
    router.version(2, (v2) => v2.get('/ping', (ctx) => ctx.text('pong')));
    const nested = new Router();
    nested.get('/inner', (ctx) => ctx.text('inner'));
    router.mount('/outer', nested);
    const { port } = await serve((app) => app.use(router));
    expect((await request(port, { path: '/admin/stats' })).json()).toEqual({ stats: true });
    expect((await request(port, { path: '/v2/ping' })).text).toBe('pong');
    expect((await request(port, { path: '/outer/inner' })).text).toBe('inner');
    expect((await request(port, { path: '/admin' })).status).toBe(404);
  });

  it('router.middleware(prefix) mounts on segment boundaries', async () => {
    const router = new Router();
    router.get('/list', (ctx) => ctx.text('list'));
    const { port } = await serve((app) => {
      app.use(router.middleware('/items/'));
      app.get('/itemsx/list', (ctx) => ctx.text('other'));
    });
    expect((await request(port, { path: '/items/list' })).text).toBe('list');
    expect((await request(port, { path: '/itemsx/list' })).text).toBe('other');
  });

  it('runs router.param() handlers and stops when they respond', async () => {
    const router = new Router();
    router.param('id', (ctx, next, value) => {
      if (value === '0') {
        ctx.status(404).json({ error: 'no user' });
        return;
      }
      ctx.state.user = { id: value };
      next();
    });
    router.get('/users/:id', (ctx) => ctx.json(ctx.state.user));
    const { port } = await serve((app) => app.use(router));
    expect((await request(port, { path: '/users/7' })).json()).toEqual({ id: '7' });
    const missing = await request(port, { path: '/users/0' });
    expect(missing.status).toBe(404);
    expect(missing.json()).toEqual({ error: 'no user' });
  });

  it('an error skips the remaining routes and reaches the error handler', async () => {
    const reached = [];
    const { port } = await serve((app) => {
      app.get('/x', () => {
        throw spark.errors.forbidden('nope');
      });
      app.get('/x', (ctx) => {
        reached.push('second');
        ctx.text('should not run');
      });
    });
    const res = await request(port, { path: '/x' });
    expect(res.status).toBe(403);
    expect(res.json()).toMatchObject({ error: 'nope', code: 'FORBIDDEN' });
    expect(reached).toEqual([]);
  });

  it('supports RegExp and array paths', async () => {
    const router = new Router();
    router.get(/^\/re\/\d+$/, (ctx) => ctx.text('regex'));
    router.get(['/one', '/two'], (ctx) => ctx.text('array'));
    const { port } = await serve((app) => app.use(router));
    expect((await request(port, { path: '/re/12' })).text).toBe('regex');
    expect((await request(port, { path: '/two' })).text).toBe('array');
    expect(Router.pathToRegExp('/x/:id').keys).toEqual([{ name: 'id', optional: false }]);
    expect(Router.match('/x/5', Router.pathToRegExp('/x/:id').regexp, [{ name: 'id' }])).toEqual({
      path: '/x/5',
      params: { id: '5' },
    });
  });

  it('rejects invalid handlers', () => {
    const app = new spark.Spark();
    expect(() => app.get('/x', 'not a function')).toThrow('Handler must be a function');
    expect(() => app.use(42)).toThrow(TypeError);
    expect(() => new Router().use('/x', 42)).toThrow(TypeError);
  });
});
