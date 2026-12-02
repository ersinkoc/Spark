import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { require } from './helpers.mjs';

const { createMiddleware } = require('../src/core/middleware.js');
const logger = require('../src/middleware/logger.js');

/** Minimal context double with the members these middlewares touch. */
function fakeCtx(overrides = {}) {
  const headers = {};
  const ctx = {
    method: 'GET',
    path: '/',
    url: '/',
    statusCode: 200,
    headers,
    reqHeaders: {},
    req: { httpVersion: '1.1' },
    res: { getHeader: (name) => headers[name.toLowerCase()] },
    sent: undefined,
    set(name, value) {
      headers[name.toLowerCase()] = value;
      return ctx;
    },
    get(name) {
      return ctx.reqHeaders[name.toLowerCase()];
    },
    getHeader(name) {
      return headers[name.toLowerCase()];
    },
    ip: () => '127.0.0.1',
    status(code) {
      ctx.statusCode = code;
      return ctx;
    },
    send(data) {
      ctx.sent = data;
      return ctx;
    },
    json(data) {
      ctx.sent = data;
      return ctx;
    },
    end() {
      return ctx;
    },
    ...overrides,
  };
  return ctx;
}

const mw = createMiddleware({});

describe('createMiddleware shortcuts', () => {
  it('creates raw/deflate/brotli middlewares', () => {
    expect(typeof mw.raw()).toBe('function');
    expect(typeof mw.deflate()).toBe('function');
    expect(typeof mw.brotli()).toBe('function');
  });

  it('unless runs the middleware only when the condition is false', async () => {
    const inner = vi.fn(async (_ctx, next) => next());
    const next = vi.fn(async () => {});
    await mw.unless(true, inner)(fakeCtx(), next);
    expect(inner).not.toHaveBeenCalled();
    await mw.unless(false, inner)(fakeCtx(), next);
    expect(inner).toHaveBeenCalledTimes(1);
    await mw.unless((ctx) => ctx.path === '/skip', inner)(fakeCtx({ path: '/skip' }), next);
    await mw.unless((ctx) => ctx.path === '/skip', inner)(fakeCtx({ path: '/run' }), next);
    expect(inner).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenCalledTimes(4);
  });

  it('skipIf continues only when the condition holds', async () => {
    const next = vi.fn(async () => {});
    await mw.skipIf(true)(fakeCtx(), next);
    await mw.skipIf(false)(fakeCtx(), next);
    await mw.skipIf(() => true)(fakeCtx(), next);
    await mw.skipIf(() => false)(fakeCtx(), next);
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('responseTime, requestId and healthCheck set their headers and bodies', async () => {
    const next = async () => {};
    const ctx = fakeCtx();
    await mw.responseTime()(ctx, next);
    expect(ctx.headers['x-response-time']).toMatch(/^\d+ms$/);

    await mw.requestId()(ctx, next);
    expect(ctx.requestId).toMatch(/^[0-9a-f]{32}$/);
    expect(ctx.headers['x-request-id']).toBe(ctx.requestId);

    const health = fakeCtx({ path: '/health' });
    await mw.healthCheck()(health, next);
    expect(health.sent.status).toBe('healthy');
    const custom = fakeCtx({ path: '/up' });
    await mw.healthCheck('/up')(custom, next);
    expect(custom.sent.status).toBe('healthy');
    const other = fakeCtx({ path: '/x' });
    const passed = vi.fn(async () => {});
    await mw.healthCheck()(other, passed);
    expect(passed).toHaveBeenCalled();
  });

  it('favicon serves the icon, falls through for other paths and 404s when missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spark-favicon-'));
    try {
      const file = join(dir, 'favicon.ico');
      writeFileSync(file, Buffer.from([1, 2, 3]));
      const serve = mw.favicon(file);
      const ctx = fakeCtx({ path: '/favicon.ico' });
      await serve(ctx, async () => {});
      expect(ctx.headers['content-type']).toBe('image/x-icon');
      expect(Buffer.from(ctx.sent)).toEqual(Buffer.from([1, 2, 3]));
      // already loaded
      const again = fakeCtx({ path: '/favicon.ico' });
      await serve(again, async () => {});
      expect(again.sent).toBeDefined();

      const next = vi.fn(async () => {});
      await serve(fakeCtx({ path: '/other' }), next);
      expect(next).toHaveBeenCalled();

      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const missing = mw.favicon(join(dir, 'missing.ico'));
      const ctx404 = fakeCtx({ path: '/favicon.ico' });
      await missing(ctx404, async () => {});
      expect(ctx404.statusCode).toBe(404);
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('logger variants', () => {
  const stream = () => {
    const lines = [];
    return { lines, write: (line) => lines.push(line) };
  };

  it('formats tokens with defaults for missing values', async () => {
    const out = stream();
    const ctx = fakeCtx({ originalUrl: '/orig', user: { name: 'ann' } });
    ctx.reqHeaders['referer'] = 'https://ref.test';
    await logger({
      stream: out,
      format:
        ':method :url :status :remote-user :referrer :user-agent :content-length :missing-token',
    })(ctx, async () => {});
    expect(out.lines[0]).toBe('GET /orig 200 ann https://ref.test - - -\n');
  });

  it('uses explicit lengths, response headers and context headers for content-length', () => {
    const out = stream();
    const log = new logger.Logger({ stream: out, format: ':content-length' });
    log.log(fakeCtx(), Date.now(), 42);
    const withHeader = fakeCtx();
    withHeader.set('Content-Length', '7');
    log.log(withHeader, Date.now());
    const noRes = fakeCtx({ res: undefined, getHeader: () => '9' });
    log.log(noRes, Date.now());
    const noIp = fakeCtx({ ip: () => '' });
    new logger.Logger({ stream: out, format: ':remote-addr' }).log(noIp, Date.now());
    expect(out.lines).toEqual(['42\n', '7\n', '9\n', '-\n']);
  });

  it('skips lines and emits log events without a stream', () => {
    const skipped = stream();
    new logger.Logger({ stream: skipped, skip: () => true }).log(fakeCtx(), Date.now());
    expect(skipped.lines).toEqual([]);

    const log = new logger.Logger({ stream: null });
    const onLog = vi.fn();
    log.on('log', onLog);
    log.log(fakeCtx(), Date.now());
    expect(onLog).toHaveBeenCalled();
  });

  it('logs immediately with requestLogger', async () => {
    const out = stream();
    const next = vi.fn(async () => {
      expect(out.lines).toEqual(['GET /\n']);
    });
    await logger.requestLogger({ stream: out })(fakeCtx(), next);
    expect(next).toHaveBeenCalled();
    expect(out.lines).toHaveLength(1);
  });

  it('supports morgan presets, custom formats and the dev default', async () => {
    const out = stream();
    await logger.morgan('tiny', { stream: out })(fakeCtx(), async () => {});
    await logger.morgan(':method only', { stream: out })(fakeCtx(), async () => {});
    await logger.morgan(undefined, { stream: out })(fakeCtx(), async () => {});
    await logger.accessLog({ stream: out })(fakeCtx(), async () => {});
    expect(out.lines[0]).toMatch(/^GET \/ 200 - - \d+ ms\n$/);
    expect(out.lines[1]).toBe('GET only\n');
    expect(out.lines[2]).toMatch(/^GET \/ 200 \d+ ms - -\n$/);
    expect(out.lines[3]).toContain('"GET / HTTP/1.1" 200');
  });

  it('colors status codes and methods in the dev logger', async () => {
    const out = stream();
    const dev = logger.devLogger({ stream: out });
    for (const [method, statusCode] of [
      ['GET', 200],
      ['POST', 301],
      ['PUT', 404],
      ['DELETE', 500],
      ['TRACE', 100],
    ]) {
      await dev(fakeCtx({ method, statusCode }), async () => {});
    }
    expect(out.lines[0]).toContain('\x1b[32mGET');
    expect(out.lines[1]).toContain('\x1b[36m301');
    expect(out.lines[2]).toContain('\x1b[33m404');
    expect(out.lines[3]).toContain('\x1b[31m500');
    expect(out.lines[4]).toContain('\x1b[37mTRACE');
    expect(out.lines[4]).toContain(' 100 ');
  });

  it('logs only errors with errorLogger and JSON with structuredLogger', async () => {
    const out = stream();
    const errors = logger.errorLogger({ stream: out, format: ':status' });
    await errors(fakeCtx({ statusCode: 200 }), async () => {});
    await errors(fakeCtx({ statusCode: 503 }), async () => {});
    expect(out.lines).toEqual(['503\n']);

    const json = stream();
    await logger.structuredLogger({ stream: json })(fakeCtx(), async () => {});
    expect(JSON.parse(json.lines[0])).toMatchObject({
      method: 'GET',
      url: '/',
      status: 200,
      ip: '127.0.0.1',
    });
  });
});

describe('health check middleware', () => {
  const healthCheck = require('../src/middleware/health.js');
  const os = require('os');
  const fs = require('fs');

  async function run(mwFn, overrides = {}) {
    const ctx = fakeCtx({ path: '/_health', ...overrides });
    await mwFn(ctx, async () => {});
    return ctx;
  }

  it('passes through other paths and rejects other methods', async () => {
    const next = vi.fn(async () => {});
    await healthCheck()(fakeCtx({ path: '/x' }), next);
    expect(next).toHaveBeenCalled();
    const ctx = await run(healthCheck(), { method: 'POST' });
    expect(ctx.statusCode).toBe(405);
  });

  it('reports memory and cpu levels with details', async () => {
    const total = vi.spyOn(os, 'totalmem').mockReturnValue(100);
    const free = vi.spyOn(os, 'freemem');
    const load = vi.spyOn(os, 'loadavg');
    const cpus = vi.spyOn(os, 'cpus').mockReturnValue([{}, {}]);
    try {
      const mwFn = healthCheck({
        includeDetails: true,
        checks: { uptime: true, memory: true, cpu: true, disk: true, custom: [] },
      });
      free.mockReturnValue(50);
      load.mockReturnValue([0.2, 0, 0]);
      let ctx = await run(mwFn);
      expect(ctx.statusCode).toBe(200);
      expect(ctx.sent.details.memory.system.percentage).toBe(50);
      expect(ctx.sent.details.cpu.cores).toBe(2);
      expect(ctx.sent.checks.find((c) => c.name === 'disk').status).toBe('healthy');
      expect(ctx.sent.system.pid).toBe(process.pid);

      free.mockReturnValue(20);
      load.mockReturnValue([1.4, 0, 0]);
      ctx = await run(mwFn);
      expect(ctx.sent.checks.find((c) => c.name === 'memory').status).toBe('degraded');
      expect(ctx.sent.checks.find((c) => c.name === 'cpu').status).toBe('degraded');
      expect(ctx.statusCode).toBe(503);

      free.mockReturnValue(5);
      load.mockReturnValue([1.8, 0, 0]);
      ctx = await run(mwFn);
      expect(ctx.sent.checks.find((c) => c.name === 'memory').status).toBe('unhealthy');
      expect(ctx.sent.checks.find((c) => c.name === 'cpu').status).toBe('unhealthy');
    } finally {
      total.mockRestore();
      free.mockRestore();
      load.mockRestore();
      cpus.mockRestore();
    }
  });

  it('omits details and disabled checks', async () => {
    const ctx = await run(
      healthCheck({
        includeDetails: false,
        checks: { uptime: false, memory: false, cpu: false, disk: false, custom: [] },
      })
    );
    expect(ctx.sent.checks).toEqual([]);
    expect(ctx.sent.details).toBeUndefined();
    const withUptime = await run(
      healthCheck({
        includeDetails: false,
        checks: { uptime: true, memory: false, cpu: false, disk: false, custom: [] },
      })
    );
    expect(withUptime.sent.checks.map((c) => c.name)).toEqual(['uptime']);
  });

  it('formats long uptimes and reports inaccessible disks', async () => {
    const uptime = vi.spyOn(process, 'uptime').mockReturnValue(90061);
    const statSpy = vi.spyOn(fs, 'stat').mockImplementation((_p, cb) => cb(new Error('gone')));
    try {
      const fresh = await import('../src/middleware/health.js?fresh=' + Date.now());
      const mwFn = (fresh.default || fresh)({
        includeDetails: true,
        checks: { uptime: true, memory: false, cpu: false, disk: true, custom: [] },
      });
      const ctx = await run(mwFn);
      expect(ctx.sent.details.uptime.formatted).toBe('1d 1h 1m 1s');
      expect(ctx.sent.checks.find((c) => c.name === 'disk')).toMatchObject({
        status: 'unhealthy',
        error: 'gone',
      });

      uptime.mockReturnValue(0.2);
      const zero = await run(mwFn);
      expect(zero.sent.details.uptime.formatted).toBe('0s');
    } finally {
      uptime.mockRestore();
      statSpy.mockRestore();
    }
  });

  it('returns 503 when the checks themselves throw', async () => {
    const ctx = await run(healthCheck({ checks: null }));
    expect(ctx.statusCode).toBe(503);
    expect(ctx.sent.checks).toEqual([]);
  });
});
