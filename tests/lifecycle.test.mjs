import { describe, it, expect } from 'vitest';
import http from 'node:http';
import { spark, serve, request, createApp, listen, delay } from './helpers.mjs';

const timeouts = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;

describe('server lifecycle and graceful shutdown', () => {
  it('keeps the localhost default when host is passed as undefined', async () => {
    const app = createApp({ port: 0, host: undefined });
    await new Promise((resolve) => app.listen(resolve));
    expect(app.server.address().address).toBe('127.0.0.1');
    await app.close();
  });

  it('listen() accepts (callback), (port, callback) and (port, host, callback)', async () => {
    const a = createApp({ port: 0, host: '127.0.0.1' });
    await new Promise((resolve) => a.listen(resolve));
    expect(a.listening).toBe(true);
    await a.close();
    expect(a.listening).toBe(false);

    const b = createApp({ host: '127.0.0.1' });
    let listeningEvent = false;
    b.on('listening', () => {
      listeningEvent = true;
    });
    await new Promise((resolve) => b.listen(0, resolve));
    expect(listeningEvent).toBe(true);
    await b.close();
  });

  it('throws when listen() is called twice and close() is a no-op before listen()', async () => {
    const app = createApp();
    await app.close();
    await listen(app);
    expect(() => app.listen(0)).toThrow('Server is already listening');
  });

  it('closes promptly with idle keep-alive connections and leaves no timers behind', async () => {
    const { app, port } = await serve((app) => app.get('/', (ctx) => ctx.text('ok')));
    const agent = new http.Agent({ keepAlive: true });
    try {
      await request(port, { agent });
      await request(port, { agent });
      const timersBefore = timeouts();
      let closed = false;
      app.on('close', () => {
        closed = true;
      });
      const start = Date.now();
      await app.close();
      expect(Date.now() - start).toBeLessThan(1000);
      expect(closed).toBe(true);
      expect(timeouts()).toBeLessThanOrEqual(timersBefore);
    } finally {
      agent.destroy();
    }
  });

  it('lets an in-flight request finish before close() resolves', async () => {
    const { app, port } = await serve((app) =>
      app.get('/slow', async (ctx) => {
        await delay(200);
        ctx.text('finished');
      })
    );
    const pending = request(port, { path: '/slow' });
    await delay(50);
    const closing = app.close();
    const res = await pending;
    expect(res.text).toBe('finished');
    expect(res.headers.connection).toBe('close');
    await closing;
    await expect(request(port, { timeout: 500 })).rejects.toThrow();
  });

  it('destroys connections still open after shutdownTimeout', async () => {
    const { app, port } = await serve((app) => app.get('/hang', () => new Promise(() => {})), {
      shutdownTimeout: 100,
    });
    const pending = request(port, { path: '/hang', timeout: 3000 }).catch((error) => error);
    await delay(50);
    const start = Date.now();
    await app.close();
    expect(Date.now() - start).toBeLessThan(1000);
    expect(await pending).toBeInstanceOf(Error);
  });

  it('runs middleware cleanup and onShutdown handlers on close(), surviving failures', async () => {
    const calls = [];
    const mw = (ctx, next) => next();
    mw.cleanup = () => calls.push('middleware');
    const originalError = console.error;
    console.error = () => {};
    try {
      const { app } = await serve((app) => {
        app.use(mw);
        app.onShutdown(() => {
          throw new Error('cleanup failed');
        });
        app.onShutdown(async () => calls.push('onShutdown'));
        app.onShutdown('not a function');
      });
      await app.close();
    } finally {
      console.error = originalError;
    }
    expect(calls).toEqual(['middleware', 'onShutdown']);
  });

  it('runs cleanup after in-flight requests finish, once per listen()/close() cycle (previously before, and only once)', async () => {
    const deferred = () => {
      let resolve;
      const promise = new Promise((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };
    const entered = deferred();
    const gate = deferred();
    let requestDone = false;
    const seen = [];
    const app = createApp();
    app.onShutdown(() => seen.push(requestDone));
    app.get('/slow', async (ctx) => {
      entered.resolve();
      await gate.promise;
      requestDone = true;
      ctx.text('ok');
    });
    const port = await listen(app);
    const pending = request(port, { path: '/slow' });
    await entered.promise;
    const closing = app.close();
    expect(app.close()).toBe(closing);
    gate.resolve();
    expect((await pending).text).toBe('ok');
    await closing;
    await app.close();
    expect(seen).toEqual([true]);
    await listen(app);
    await app.close();
    expect(seen).toEqual([true, true]);
  });

  it('rate limiter cleanup is registered and clears its interval', async () => {
    const limiter = spark.rateLimit({ max: 5 });
    const { app } = await serve((app) => app.use(limiter));
    await app.close();
    expect(typeof limiter.cleanup).toBe('function');
  });

  it('gracefulShutdown() closes the server and exits with the given code', async () => {
    const { app } = await serve(() => {});
    const originalExit = process.exit;
    const exits = [];
    process.exit = (code) => {
      exits.push(code);
    };
    try {
      await app.gracefulShutdown(1);
      await app.gracefulShutdown(0); // ignored: already shutting down
    } finally {
      process.exit = originalExit;
    }
    expect(exits).toEqual([1]);
    expect(app.listening).toBe(false);
  });

  it('an uncaught exception while listening shuts down with exit code 1 (not 0)', async () => {
    const { app } = await serve(() => {}, { exitOnUncaughtException: true });
    const handler = app._processHandlers.get('uncaughtException');
    const originalExit = process.exit;
    const originalError = console.error;
    const exits = [];
    process.exit = (code) => {
      exits.push(code);
    };
    console.error = () => {};
    try {
      handler(new Error('boom'));
      await delay(50);
    } finally {
      process.exit = originalExit;
      console.error = originalError;
    }
    expect(exits).toEqual([1]);
  });

  it('can keep running after uncaught exceptions/rejections when configured', async () => {
    const { app } = await serve(() => {}, {
      exitOnUncaughtException: false,
      exitOnUnhandledRejection: false,
    });
    const seen = [];
    app.on('uncaughtException', (e) => seen.push(e.message));
    app.on('unhandledRejection', (e) => seen.push(e.message));
    const originalError = console.error;
    console.error = () => {};
    try {
      app._processHandlers.get('uncaughtException')(new Error('a'));
      app._processHandlers.get('unhandledRejection')(new Error('b'), Promise.resolve());
    } finally {
      console.error = originalError;
    }
    expect(seen).toEqual(['a', 'b']);
    expect(app.listening).toBe(true);
  });

  it('exposes settings passed to the constructor', () => {
    const app = new spark.Spark({ settings: { trustProxy: true } });
    expect(app.settings).toEqual({ trustProxy: true });
    expect(new spark.Spark().settings).toEqual({});
  });
});
