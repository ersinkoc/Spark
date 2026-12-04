import { describe, it, expect, afterEach, vi } from 'vitest';
import cluster from 'node:cluster';
import { Readable } from 'node:stream';
import {
  spark,
  serve,
  request,
  rawRequest,
  statusLine,
  delay,
  createApp,
  listen,
} from './helpers.mjs';

const originalEnv = process.env.NODE_ENV;
afterEach(() => {
  process.env.NODE_ENV = originalEnv;
});

describe('error handling', () => {
  it('turns an async handler rejection into a 500 without leaking the message, and keeps serving', async () => {
    const { port, app } = await serve((app) => {
      app.get('/boom', async () => {
        await delay(1);
        throw new Error('db password=hunter2');
      });
      app.get('/ok', (ctx) => ctx.text('still alive'));
    });
    const res = await request(port, { path: '/boom' });
    expect(res.status).toBe(500);
    expect(res.json()).toEqual({ status: 500, error: 'Internal Server Error' });
    expect(res.text).not.toContain('hunter2');
    expect(app.errors.map((e) => e.message)).toEqual(['db password=hunter2']);
    expect((await request(port, { path: '/ok' })).text).toBe('still alive');
  });

  it('handles synchronous throws, rejected next() and next(error)', async () => {
    const { port } = await serve((app) => {
      app.get('/sync', () => {
        throw new Error('sync');
      });
      app.get('/next-error', (ctx, next) => next(spark.createError('teapot', 418, 'TEAPOT')));
      app.use('/mw', () => Promise.reject(spark.errors.unauthorized()));
    });
    expect((await request(port, { path: '/sync' })).status).toBe(500);
    const teapot = await request(port, { path: '/next-error' });
    expect(teapot.status).toBe(418);
    expect(teapot.json()).toEqual({ status: 418, error: 'teapot', code: 'TEAPOT' });
    const unauthorized = await request(port, { path: '/mw' });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.json().error).toBe('Unauthorized');
  });

  it('exposes 4xx details but not 5xx details outside development', async () => {
    const { port } = await serve((app) => {
      app.get('/400', () => {
        const err = spark.errors.badRequest('bad input');
        err.details = { field: 'name' };
        throw err;
      });
      app.get('/503', () => {
        const err = spark.errors.serviceUnavailable('redis down at 10.0.0.5');
        err.details = { host: '10.0.0.5' };
        throw err;
      });
    });
    expect((await request(port, { path: '/400' })).json()).toEqual({
      status: 400,
      error: 'bad input',
      code: 'BAD_REQUEST',
      details: { field: 'name' },
    });
    expect((await request(port, { path: '/503' })).json()).toEqual({
      status: 503,
      error: 'Internal Server Error',
    });
  });

  it('includes message and stack in development mode', async () => {
    process.env.NODE_ENV = 'development';
    const { port } = await serve((app) =>
      app.get('/dev', () => {
        throw new Error('visible in dev');
      })
    );
    const body = (await request(port, { path: '/dev' })).json();
    expect(body.error).toBe('visible in dev');
    expect(body.stack).toContain('visible in dev');
  });

  it('falls back to 500 for invalid error status codes instead of hanging', async () => {
    const { port } = await serve((app) => {
      app.get('/weird', () => {
        const err = new Error('weird');
        err.status = 'not-a-number';
        throw err;
      });
      app.get('/success-status', () => {
        const err = new Error('success?');
        err.status = 200;
        throw err;
      });
      app.get('/huge', () => {
        const err = new Error('huge');
        err.statusCode = 1000;
        throw err;
      });
    });
    for (const path of ['/weird', '/success-status', '/huge']) {
      expect((await request(port, { path, timeout: 2000 })).status, path).toBe(500);
    }
  });

  it('ignores errors thrown after the response was sent', async () => {
    const { port, app } = await serve((app) =>
      app.get('/late', (ctx) => {
        ctx.text('done');
        throw new Error('after send');
      })
    );
    const res = await request(port, { path: '/late' });
    expect(res.status).toBe(200);
    expect(res.text).toBe('done');
    expect(app.errors).toHaveLength(1);
  });

  it('answers 400 to a request whose Host header cannot form a URL (previously hung)', async () => {
    const { port } = await serve((app) => app.get('/', (ctx) => ctx.text('ok')));
    const raw = await rawRequest(port, 'GET / HTTP/1.1\r\nHost: [::1\r\nConnection: close\r\n\r\n');
    expect(statusLine(raw)).toBe('HTTP/1.1 400 Bad Request');
    expect((await request(port)).text).toBe('ok');
  });

  it('answers 400 to malformed HTTP', async () => {
    const { port } = await serve((app) => app.get('/', (ctx) => ctx.text('ok')));
    const raw = await rawRequest(port, 'NOT HTTP AT ALL\r\n\r\n');
    expect(statusLine(raw)).toBe('HTTP/1.1 400 Bad Request');
  });

  it('rejects CRLF header injection from handlers with a 500', async () => {
    const { port } = await serve((app) => {
      app.get('/inject', (ctx) => {
        ctx.set('X-User', 'a\r\nSet-Cookie: admin=1');
        ctx.text('unreachable');
      });
    });
    const res = await request(port, { path: '/inject' });
    expect(res.status).toBe(500);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['x-user']).toBeUndefined();
  });

  it('destroys the connection when a streamed body fails mid-way', async () => {
    const { port } = await serve((app) =>
      app.get('/stream', (ctx) => {
        let sent = false;
        const source = new Readable({
          read() {
            if (!sent) {
              sent = true;
              this.push('partial');
            } else {
              this.destroy(new Error('disk read failed'));
            }
          },
        });
        return ctx.stream(source);
      })
    );
    await expect(request(port, { path: '/stream' })).rejects.toThrow();
    expect((await request(port, { path: '/missing' })).status).toBe(404);
  });

  it('does not install process listeners until listen() and removes them on close()', async () => {
    const events = ['uncaughtException', 'unhandledRejection', 'SIGTERM', 'SIGINT'];
    const counts = () => events.map((e) => process.listenerCount(e));
    const before = counts();
    for (let i = 0; i < 20; i++) new spark.Spark();
    expect(counts()).toEqual(before);

    const app = createApp({ handleSignals: true });
    await listen(app);
    expect(process.listenerCount('uncaughtException')).toBe(before[0] + 1);
    expect(process.listenerCount('SIGTERM')).toBe(before[2] + 1);
    await app.close();
    expect(counts()).toEqual(before);
  });

  it('cluster mode: close() removes the worker restart listener', async () => {
    const originalFork = cluster.fork;
    let forks = 0;
    cluster.fork = () => {
      forks++;
      return {};
    };
    const existing = cluster.listeners('exit');
    const before = existing.length;
    try {
      const app = new spark.Spark({ cluster: true });
      app.listen(0, '127.0.0.1');
      app.listen(0, '127.0.0.1');
      expect(cluster.listenerCount('exit')).toBe(before + 1);
      await app.close();
      expect(cluster.listenerCount('exit')).toBe(before);
      forks = 0;
      cluster.emit('exit', {}, 0, null);
      expect(forks).toBe(0);
    } finally {
      cluster.fork = originalFork;
      for (const listener of cluster.listeners('exit')) {
        if (!existing.includes(listener)) cluster.removeListener('exit', listener);
      }
    }
  });

  it('errorHandling.errorHandler hides 5xx messages outside development', () => {
    const sent = {};
    const ctx = {
      responded: false,
      status(code) {
        sent.status = code;
        return this;
      },
      json(body) {
        sent.body = body;
        return this;
      },
    };
    const originalError = console.error;
    console.error = () => {};
    try {
      spark.errorHandling.errorHandler(new Error('secret'), ctx, () => {});
    } finally {
      console.error = originalError;
    }
    expect(sent).toEqual({ status: 500, body: { status: 500, error: 'Internal Server Error' } });
  });

  it('asyncHandler emits the error on the app and rethrows', async () => {
    const { port, app } = await serve((app) =>
      app.get(
        '/wrapped',
        spark.asyncHandler(async () => {
          throw spark.errors.conflict('dup');
        })
      )
    );
    const res = await request(port, { path: '/wrapped' });
    expect(res.status).toBe(409);
    expect(app.errors.length).toBe(2);
  });
});

describe("a throwing 'error' listener", () => {
  it('still sends the error response and is printed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { port } = await serve((app) => {
        app.on('error', () => {
          throw new Error('listener failed');
        });
        app.get('/', () => {
          throw new Error('route failed');
        });
      });

      const res = await request(port);

      expect(res.status).toBe(500);
      expect(error).toHaveBeenCalledWith(
        "[@oxog/spark] 'error' listener failed:",
        expect.objectContaining({ message: 'listener failed' })
      );
    } finally {
      error.mockRestore();
    }
  });
});
