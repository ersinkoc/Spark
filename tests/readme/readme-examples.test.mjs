/**
 * README examples, verbatim. Every ```javascript block of README.md is reproduced below
 * between `README` markers, `require('@oxog/spark')` included (it resolves to this
 * package's own source through its "exports"), and run. Names the examples take for granted
 * (`authenticate`, `requireAuth`, `fs`, ...) are declared just before each block. A line
 * marked `// (test)` inside a block is not part of the README (the drift guard leaves it out).
 *
 * The examples listen on port 3000: `http.Server.prototype.listen` is wrapped so that every
 * server binds an ephemeral port on 127.0.0.1 instead (the port the example asked for is
 * recorded), and each app is closed after its test. The responses come from real HTTP
 * requests to that port.
 *
 * The same blocks are type-checked with `checkJs` and `strict` in
 * tests/types/readme-examples.cjs. The drift guard at the bottom fails when the README
 * changes without both files, and checks that every name a README block takes from
 * `require('@oxog/spark')` is exported.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { once } from 'node:events';
import { readFileSync, mkdtempSync, writeFileSync, rmSync, createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { require, spark, createApp, listen, request, cookieHeader } from '../helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

/** The ports the examples asked for, in order. */
let requestedPorts;
/** Apps the examples created, closed after each test. */
let apps;

beforeEach(() => {
  requestedPorts = [];
  apps = [];
  const realListen = http.Server.prototype.listen;
  vi.spyOn(http.Server.prototype, 'listen').mockImplementation(function (port, host, callback) {
    requestedPorts.push(port);
    if (typeof host === 'function') callback = host;
    return realListen.call(this, 0, '127.0.0.1', callback);
  });
});

afterEach(async () => {
  await Promise.all(apps.map((app) => app.close()));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Waits until the app the example started is listening and returns its (ephemeral) port. */
async function started(app) {
  apps.push(app);
  if (!app.listening) await once(app, 'listening');
  return app.server.address().port;
}

function captureLogs() {
  const logs = [];
  vi.spyOn(console, 'log').mockImplementation((...args) => {
    logs.push(args);
  });
  return logs;
}

describe('README examples', () => {
  it('Quick Start', async () => {
    const logs = captureLogs();
    // README:begin
    const { Spark } = require('@oxog/spark');

    const app = new Spark({
      port: 3000,
      host: '0.0.0.0'
    });

    app.get('/', (ctx) => {
      ctx.json({ message: 'Welcome to Spark!' });
    });

    app.listen(() => {
      console.log(`Server is running at http://localhost:3000`);
    });
    // README:end
    const port = await started(app);
    expect(requestedPorts).toEqual([3000]);
    expect(logs).toEqual([['Server is running at http://localhost:3000']]);
    const res = await request(port);
    expect(res.status).toBe(200);
    expect(res.json()).toEqual({ message: 'Welcome to Spark!' });
  });

  it('Security', async () => {
    vi.stubEnv('SESSION_SECRET', 'session-secret-from-env');
    vi.stubEnv('CSRF_SECRET', 'csrf-secret-from-env');
    // README:begin
    const { Spark, security, cors, rateLimit, bodyParser, session, static: serveStatic } = require('@oxog/spark');

    const app = new Spark({ settings: { trustProxy: true } }); // behind a proxy
    app.use(security());                                    // CSP, HSTS, X-Frame-Options, nosniff, ...
    app.use(cors({ origin: ['https://app.example.com'] }));  // whitelist; sends Vary: Origin
    app.use(rateLimit({ max: 100, windowMs: 60000 }));      // 429 + Retry-After per client IP
    app.use(bodyParser({ limit: '1mb' }));                  // 413 above the limit, also for chunked/gzip bodies
    const sessionSecret = process.env.SESSION_SECRET;
    const csrfSecret = process.env.CSRF_SECRET;
    if (!sessionSecret || !csrfSecret) throw new Error('SESSION_SECRET and CSRF_SECRET must be set');
    app.use(session({ secret: sessionSecret }));
    app.use(security.csrf({ secret: csrfSecret }));        // per-client tokens
    app.use(serveStatic('./public'));                       // blocks ../, %2e%2e%2f, null bytes, dotfiles

    app.get('/form', (ctx) => ctx.json({ csrfToken: security.csrfToken(ctx) }));
    // README:end
    app.post('/form', (ctx) => ctx.json({ saved: true }));
    app.listen(3000);
    const port = await started(app);

    const form = await request(port, {
      path: '/form',
      headers: { origin: 'https://app.example.com' },
    });
    expect(form.status).toBe(200);
    const { csrfToken } = form.json();
    expect(csrfToken).toMatch(/\S{16,}/);
    expect(form.headers['content-security-policy']).toBeTruthy();
    expect(form.headers['x-frame-options']).toBeTruthy();
    expect(form.headers['x-content-type-options']).toBe('nosniff');
    expect(form.headers['access-control-allow-origin']).toBe('https://app.example.com');
    expect(form.headers.vary).toMatch(/Origin/);

    // The token is bound to this client (its session cookie) and accepted from x-csrf-token
    const cookie = cookieHeader(form);
    const post = (headers) =>
      request(port, {
        method: 'POST',
        path: '/form',
        headers: { 'content-type': 'application/json', cookie, ...headers },
        body: '{}',
      });
    expect((await post({})).status).toBe(403);
    expect((await post({ 'x-csrf-token': 'forged' })).status).toBe(403);
    const accepted = await post({ 'x-csrf-token': csrfToken });
    expect(accepted.status).toBe(200);
    expect(accepted.json()).toEqual({ saved: true });

    // Other origins are not allowed
    const other = await request(port, { path: '/form', headers: { origin: 'https://evil.example' } });
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
    // 413 above the body limit
    const big = await request(port, {
      method: 'POST',
      path: '/form',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrfToken },
      body: JSON.stringify({ data: 'x'.repeat(1024 * 1024 + 1) }),
    });
    expect(big.status).toBe(413);
  });

  it('Security: a missing secret fails at setup', () => {
    vi.stubEnv('SESSION_SECRET', undefined);
    vi.stubEnv('CSRF_SECRET', undefined);
    const { session, security } = spark;
    expect(() => session({ secret: process.env.SESSION_SECRET })).toThrow(/secret is required/);
    expect(() => security.csrf({ secret: process.env.CSRF_SECRET })).toThrow(/CSRF secret is required/);
  });

  it('Streaming and Shutdown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spark-readme-'));
    try {
      writeFileSync(join(dir, 'export.csv'), 'id,name\n1,Ada\n2,Grace\n');
      // Stands in for `require('fs')`: the README reads export.csv from the working directory
      const fs = { createReadStream: (file) => createReadStream(join(dir, file)) };
      const app = createApp();
      const port = await listen(app);
      // README:begin
      // Stream a response with backpressure (the source is destroyed if the client disconnects)
      app.get('/export', (ctx) => {
        ctx.set('Content-Type', 'text/csv');
        return ctx.stream(fs.createReadStream('export.csv'));
      });
      const csv = await request(port, { path: '/export' }); // (test)

      // Stop accepting connections, finish in-flight requests, close idle keep-alive
      // sockets, and destroy whatever is still open after `shutdownTimeout` ms (default 10000)
      await app.close();
      // README:end
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toMatch(/^text\/csv/);
      expect(csv.text).toBe('id,name\n1,Ada\n2,Grace\n');
      expect(app.listening).toBe(false);
      await expect(request(port, { timeout: 1000 })).rejects.toThrow(/ECONNREFUSED/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Streaming and Shutdown: signal listeners are removed by close()', async () => {
    const before = process.listenerCount('SIGTERM');
    const app = new spark.Spark();
    app.listen(3000);
    await started(app);
    expect(process.listenerCount('SIGTERM')).toBe(before + 1);
    await app.close();
    expect(process.listenerCount('SIGTERM')).toBe(before);
  });

  it('Examples: Basic API', async () => {
    // README:begin
    const { Spark } = require('@oxog/spark');

    const app = new Spark();

    app.get('/users', (ctx) => {
      ctx.json([
        { id: 1, name: 'John Doe' },
        { id: 2, name: 'Jane Smith' }
      ]);
    });

    app.get('/users/:id', (ctx) => {
      const { id } = ctx.params;
      ctx.json({ id, name: 'User ' + id });
    });

    app.listen(3000);
    // README:end
    const port = await started(app);
    expect(requestedPorts).toEqual([3000]);
    expect((await request(port, { path: '/users' })).json()).toEqual([
      { id: 1, name: 'John Doe' },
      { id: 2, name: 'Jane Smith' },
    ]);
    expect((await request(port, { path: '/users/42' })).json()).toEqual({ id: '42', name: 'User 42' });
  });

  it('Examples: With Middleware', async () => {
    const written = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    // README:begin
    const { Spark, middleware } = require('@oxog/spark');

    const app = new Spark();

    // Global middleware
    app.use(middleware.logger());
    app.use(middleware.cors({
      origin: 'https://example.com'
    }));

    // Route-specific middleware
    /** @type {import('@oxog/spark').Middleware} */
    const auth = (ctx, next) => {
      const token = ctx.get('Authorization');
      if (!token || token !== 'Bearer valid-token') {
        return ctx.status(401).json({ error: 'Unauthorized' });
      }
      return next();
    };

    app.get('/protected', auth, (ctx) => {
      ctx.json({ message: 'This is a protected route.' });
    });

    app.listen(3000);
    // README:end
    const port = await started(app);
    const denied = await request(port, { path: '/protected' });
    expect(denied.status).toBe(401);
    expect(denied.json()).toEqual({ error: 'Unauthorized' });
    const ok = await request(port, {
      path: '/protected',
      headers: { authorization: 'Bearer valid-token', origin: 'https://example.com' },
    });
    expect(ok.status).toBe(200);
    expect(ok.json()).toEqual({ message: 'This is a protected route.' });
    expect(ok.headers['access-control-allow-origin']).toBe('https://example.com');
    // The logger wrote a line per request
    expect(written.filter((line) => line.includes('/protected'))).toHaveLength(2);
  });

  it('Examples: E-commerce API with Sessions', async () => {
    const authenticate = (email, password) => email === 'ada@example.com' && password === 'secret';
    const user = { id: 7 };
    const requireAuth = (ctx, next) =>
      ctx.session && ctx.session.userId ? next() : ctx.status(401).json({ error: 'Log in first' });
    const getOrdersByUser = (userId) => [{ id: 1, userId, total: 42 }];
    // README:begin
    const { Spark, Router, bodyParser, session } = require('@oxog/spark');

    const app = new Spark();
    const api = new Router();

    app.use(bodyParser());

    // Session middleware with auto-save
    app.use(session({
      secret: 'your-secret-key',
      saveUninitialized: true,
      cookie: {
        maxAge: 24 * 60 * 60 * 1000, // 24 hours (milliseconds)
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production'
      }
    }));

    // Authentication
    api.post('/auth/login', (ctx) => {
      const { email, password } = ctx.body;

      if (ctx.session && authenticate(email, password)) {
        ctx.session.userId = user.id; // Auto-saved immediately
        ctx.json({ success: true });
      } else {
        ctx.status(401).json({ error: 'Invalid credentials' });
      }
    });

    // Protected routes
    api.get('/orders', requireAuth, (ctx) => {
      const orders = getOrdersByUser(ctx.session?.userId);
      ctx.json({ orders });
    });

    app.use('/api', api.routes());
    app.listen(3000);
    // README:end
    const port = await started(app);
    const login = (password) =>
      request(port, {
        method: 'POST',
        path: '/api/auth/login',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', password }),
      });

    const wrong = await login('nope');
    expect(wrong.status).toBe(401);
    expect(wrong.json()).toEqual({ error: 'Invalid credentials' });
    expect((await request(port, { path: '/api/orders' })).status).toBe(401);

    const ok = await login('secret');
    expect(ok.json()).toEqual({ success: true });
    // The session cookie is HttpOnly and lives 24 hours
    const setCookie = ok.headers['set-cookie'].join('\n');
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Max-Age=86400/i);
    const orders = await request(port, { path: '/api/orders', headers: { cookie: cookieHeader(ok) } });
    expect(orders.status).toBe(200);
    expect(orders.json()).toEqual({ orders: [{ id: 1, userId: 7, total: 42 }] });
  });
});

describe('README drift guard', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const blocks = [...readme.matchAll(/```(?:typescript|ts|js|javascript)\n([\s\S]*?)```/g)].map(
    (m) => m[1]
  );
  const normalize = (text) => text.replace(/\s+/g, ' ').trim();
  /** The README blocks reproduced in a file (lines marked "(test)" are not part of them). */
  const reproducedIn = (file) =>
    [...readFileSync(file, 'utf8').matchAll(/\/\/ README:begin\n([\s\S]*?)\/\/ README:end/g)].map(
      (m) => normalize(m[1].replace(/^.*\/\/ \(test\).*\n/gm, ''))
    );

  it.each([
    ['this file', fileURLToPath(import.meta.url)],
    ['tests/types/readme-examples.cjs', join(root, 'tests', 'types', 'readme-examples.cjs')],
  ])('every README example is reproduced verbatim in %s', (_, file) => {
    const reproduced = reproducedIn(file);
    expect(blocks).toHaveLength(6);
    expect(reproduced).toHaveLength(6);
    for (const code of blocks.map(normalize)) {
      expect(reproduced, code.slice(0, 60)).toContain(code);
    }
  });

  it("every name a README block takes from require('@oxog/spark') is exported", () => {
    const loads = blocks.flatMap((block) => [
      ...block.matchAll(/^const \{([^}]*)\} = require\('([^']+)'\);$/gm),
    ]);
    expect(loads).toHaveLength(5);
    for (const [, names, from] of loads) {
      expect(from).toBe('@oxog/spark');
      for (const name of names.split(',').map((n) => n.trim().split(':')[0].trim())) {
        expect(spark, name).toHaveProperty(name);
      }
    }
  });
});
