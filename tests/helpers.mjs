// Shared helpers: real HTTP servers on ephemeral ports and raw clients.
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import { afterEach } from 'vitest';

export const require = createRequire(import.meta.url);
export const spark = require('../src/index.js');

const running = new Set();

afterEach(async () => {
  const apps = [...running];
  running.clear();
  await Promise.all(apps.map((app) => app.close().catch(() => {})));
});

/**
 * Create an application whose 'error' events are collected instead of logged.
 */
export function createApp(options = {}) {
  const app = new spark.Spark({ exitOnUncaughtException: false, handleSignals: false, ...options });
  app.errors = [];
  app.removeAllListeners('error');
  app.on('error', (error) => app.errors.push(error));
  return app;
}

/** Listen on an ephemeral port; the app is closed after the test. */
export function listen(app) {
  return new Promise((resolve, reject) => {
    running.add(app);
    app.listen(0, '127.0.0.1', () => resolve(app.server.address().port));
    app.server.once('error', reject);
  });
}

/** Create an app, let `setup` register routes, start it and return { app, port }. */
export async function serve(setup, options) {
  const app = createApp(options);
  setup(app);
  const port = await listen(app);
  return { app, port };
}

/**
 * Send a request and buffer the response.
 * `body` may be a string, Buffer or array of chunks (sent with delays when `chunkDelay` is set).
 */
export function request(
  port,
  { method = 'GET', path = '/', headers = {}, body, agent = false, timeout = 5000 } = {}
) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers, agent }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: buffer,
          text: buffer.toString(),
          json: () => JSON.parse(buffer.toString()),
        });
      });
      res.on('error', reject);
    });
    req.setTimeout(timeout, () => req.destroy(new Error(`request timed out after ${timeout}ms`)));
    req.on('error', reject);
    if (Array.isArray(body)) {
      for (const chunk of body) req.write(chunk);
    } else if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

/** Send raw bytes over TCP and resolve with the raw response text (until close or timeout). */
export function rawRequest(port, text, { timeout = 2000 } = {}) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(text));
    let out = '';
    socket.on('data', (data) => {
      out += data;
    });
    const done = () => resolve(out);
    socket.setTimeout(timeout, () => {
      socket.destroy();
      done();
    });
    socket.on('close', done);
    socket.on('error', () => {});
  });
}

export function statusLine(raw) {
  return raw.split('\r\n')[0];
}

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Extract `name=value` pairs from Set-Cookie headers, for a Cookie request header. */
export function cookieHeader(res) {
  return (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
}
