import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spark, serve, request, rawRequest, statusLine, delay } from './helpers.mjs';

const serveStatic = spark.static;
const BIG = 48 * 1024 * 1024;
let root;
let outside;

beforeAll(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-static-'));
  root = path.join(base, 'public');
  outside = path.join(base, 'public-secret');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, '.git'));
  fs.mkdirSync(path.join(root, 'nested', '.ssh'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(root, 'hello.txt'), '0123456789');
  fs.writeFileSync(path.join(root, 'page.html'), '<h1>page</h1>');
  fs.writeFileSync(path.join(root, 'empty.txt'), '');
  fs.writeFileSync(path.join(root, 'docs', 'index.html'), '<h1>docs</h1>');
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(root, '.git', 'config'), '[core]');
  fs.writeFileSync(path.join(root, 'nested', '.ssh', 'id_rsa'), 'KEY');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside root');
  fs.writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(BIG, 1));
});

afterAll(() => {
  fs.rmSync(path.dirname(root), { recursive: true, force: true });
});

const staticApp = (options) =>
  serve((app) => {
    app.use(serveStatic(root, options));
    app.get('/fallback', (ctx) => ctx.text('fallback'));
  });

describe('static files', () => {
  it('serves files with type, length, ETag and Last-Modified', async () => {
    const { port } = await staticApp({ maxAge: 60 });
    const res = await request(port, { path: '/hello.txt' });
    expect(res.status).toBe(200);
    expect(res.text).toBe('0123456789');
    expect(res.headers).toMatchObject({
      'content-type': 'text/plain; charset=utf-8',
      'content-length': '10',
      'accept-ranges': 'bytes',
      'cache-control': 'public, max-age=60',
    });
    expect(res.headers.etag).toMatch(/^"[a-f0-9]{32}"$/);
    expect(res.headers['last-modified']).toBeDefined();
    expect((await request(port, { path: '/page.html' })).headers['content-type']).toBe(
      'text/html; charset=utf-8'
    );
    expect((await request(port, { path: '/empty.txt' })).headers['content-length']).toBe('0');
  });

  it('answers HEAD without a body', async () => {
    const { port } = await staticApp();
    const res = await request(port, { method: 'HEAD', path: '/hello.txt' });
    expect(res.status).toBe(200);
    expect(res.headers['content-length']).toBe('10');
    expect(res.body.length).toBe(0);
  });

  it('answers conditional requests with 304', async () => {
    const { port } = await staticApp();
    const first = await request(port, { path: '/hello.txt' });
    expect(
      (
        await request(port, {
          path: '/hello.txt',
          headers: { 'if-none-match': first.headers.etag },
        })
      ).status
    ).toBe(304);
    expect(
      (
        await request(port, {
          path: '/hello.txt',
          headers: { 'if-none-match': `W/${first.headers.etag}, "other"` },
        })
      ).status
    ).toBe(304);
    expect(
      (
        await request(port, {
          path: '/hello.txt',
          headers: { 'if-modified-since': first.headers['last-modified'] },
        })
      ).status
    ).toBe(304);
    expect(
      (await request(port, { path: '/hello.txt', headers: { 'if-none-match': '"stale"' } })).status
    ).toBe(200);
  });

  it('serves byte ranges with 206 and Content-Range (previously 200 without headers)', async () => {
    const { port } = await staticApp();
    const mid = await request(port, { path: '/hello.txt', headers: { range: 'bytes=2-4' } });
    expect(mid.status).toBe(206);
    expect(mid.headers['content-range']).toBe('bytes 2-4/10');
    expect(mid.headers['content-length']).toBe('3');
    expect(mid.text).toBe('234');

    const suffix = await request(port, { path: '/hello.txt', headers: { range: 'bytes=-3' } });
    expect([suffix.status, suffix.text]).toEqual([206, '789']);
    const open = await request(port, { path: '/hello.txt', headers: { range: 'bytes=7-' } });
    expect([open.status, open.text]).toEqual([206, '789']);
    const clamped = await request(port, { path: '/hello.txt', headers: { range: 'bytes=8-100' } });
    expect([clamped.status, clamped.headers['content-range']]).toEqual([206, 'bytes 8-9/10']);
  });

  it('rejects unsatisfiable ranges with 416 and ignores non-byte ranges', async () => {
    const { port } = await staticApp();
    for (const range of ['bytes=50-60', 'bytes=5-2', 'bytes=50-60,70-80']) {
      const res = await request(port, { path: '/hello.txt', headers: { range } });
      expect(res.status, range).toBe(416);
      expect(res.headers['content-range'], range).toBe('bytes */10');
    }
    expect(
      (await request(port, { path: '/hello.txt', headers: { range: 'items=0-1' } })).status
    ).toBe(200);
  });

  it('sends the whole file for several satisfiable ranges (previously 416)', async () => {
    const { port } = await staticApp();
    const multi = await request(port, { path: '/hello.txt', headers: { range: 'bytes=0-1,3-4' } });
    expect([multi.status, multi.headers['content-range'], multi.text]).toEqual([
      200,
      undefined,
      '0123456789',
    ]);
    // Only one of the ranges is satisfiable: that one is served
    const one = await request(port, { path: '/hello.txt', headers: { range: 'bytes=0-1,50-60' } });
    expect([one.status, one.headers['content-range'], one.text]).toEqual([
      206,
      'bytes 0-1/10',
      '01',
    ]);
  });

  it('blocks path traversal in every encoding', async () => {
    const { port } = await staticApp({ fallthrough: false });
    const attempts = [
      '/..%2fpublic-secret%2fsecret.txt',
      '/%2e%2e%2fpublic-secret%2fsecret.txt',
      '/%252e%252e%252fpublic-secret%252fsecret.txt',
      '/..%5cpublic-secret%5csecret.txt',
      '/hello.txt%00.png',
      '/docs/..%2f..%2fpublic-secret/secret.txt',
    ];
    for (const attempt of attempts) {
      const res = await request(port, { path: attempt });
      expect(res.status, attempt).toBe(403);
      expect(res.text, attempt).not.toContain('outside root');
    }
    // Raw and %2e-encoded '..' segments are normalized by the URL parser and stay inside the root
    expect((await request(port, { path: '/%2e%2e/public-secret/secret.txt' })).status).toBe(404);
    const raw = await rawRequest(
      port,
      'GET /../public-secret/secret.txt HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'
    );
    expect(raw).not.toContain('outside root');
    expect((await request(port, { path: '/bad%E0%A4%A' })).status).toBe(400);
  });

  it('hides dotfiles and dot-directories by default (previously /.git/config was served)', async () => {
    const { port } = await staticApp({ fallthrough: false });
    for (const p of ['/.env', '/.git/config', '/nested/.ssh/id_rsa', '/%2egit/config']) {
      expect((await request(port, { path: p })).status, p).toBe(404);
    }
    const deny = await staticApp({ dotfiles: 'deny' });
    expect((await request(deny.port, { path: '/.git/config' })).status).toBe(403);
    const allow = await staticApp({ dotfiles: 'allow' });
    expect((await request(allow.port, { path: '/.env' })).text).toBe('SECRET=1');
  });

  it('redirects directories, serves index files and tries extensions', async () => {
    const { port } = await staticApp({ extensions: ['html'] });
    const redirect = await request(port, { path: '/docs' });
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toBe('/docs/');
    expect((await request(port, { path: '/docs/' })).text).toBe('<h1>docs</h1>');
    expect((await request(port, { path: '/page' })).text).toBe('<h1>page</h1>');
  });

  it('falls through to later handlers by default and 404s when fallthrough is false', async () => {
    const { port } = await staticApp();
    expect((await request(port, { path: '/fallback' })).text).toBe('fallback');
    expect((await request(port, { path: '/missing.txt' })).status).toBe(404);
    expect((await request(port, { method: 'POST', path: '/hello.txt' })).status).toBe(404);
    const strict = await staticApp({ fallthrough: false, index: false });
    expect((await request(strict.port, { path: '/fallback' })).status).toBe(404);
    expect((await request(strict.port, { path: '/docs/' })).status).toBe(404);
  });

  it('works when mounted under a prefix', async () => {
    const { port } = await serve((app) => app.use('/assets', serveStatic(root)));
    expect((await request(port, { path: '/assets/hello.txt' })).text).toBe('0123456789');
    const redirect = await request(port, { path: '/assets/docs' });
    expect(redirect.headers.location).toBe('/assets/docs/');
  });

  it('calls setHeaders and survives it throwing', async () => {
    const { port } = await serve((app) => {
      app.use('/a', serveStatic(root, { setHeaders: (ctx) => ctx.set('X-Static', 'yes') }));
      app.use(
        '/b',
        serveStatic(root, {
          setHeaders: () => {
            throw new Error('bad hook');
          },
        })
      );
    });
    expect((await request(port, { path: '/a/hello.txt' })).headers['x-static']).toBe('yes');
    const originalError = console.error;
    console.error = () => {};
    try {
      expect((await request(port, { path: '/b/hello.txt' })).status).toBe(200);
    } finally {
      console.error = originalError;
    }
  });

  it('streams large files with backpressure instead of buffering them', async () => {
    const { port } = await staticApp();
    const streams = [];
    const originalCreateReadStream = fs.createReadStream;
    fs.createReadStream = (...args) => {
      const stream = originalCreateReadStream(...args);
      streams.push(stream);
      return stream;
    };
    let received = 0;
    try {
      await new Promise((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: '/big.bin' }, (res) => {
            expect(res.headers['content-length']).toBe(String(BIG));
            res.pause();
            // While the client does not read, the server must stop reading the file
            setTimeout(() => {
              try {
                expect(streams).toHaveLength(1);
                expect(streams[0].bytesRead).toBeLessThan(BIG);
                expect(
                  streams[0].isPaused() ||
                    streams[0].readableFlowing === false ||
                    streams[0].readableLength > 0
                ).toBe(true);
              } catch (error) {
                reject(error);
                return;
              }
              res.on('data', (chunk) => {
                received += chunk.length;
              });
              res.on('end', resolve);
              res.resume();
            }, 200);
            res.on('error', reject);
          })
          .on('error', reject);
      });
    } finally {
      fs.createReadStream = originalCreateReadStream;
    }
    expect(received).toBe(BIG);
  });

  it('survives clients aborting a download', async () => {
    const { app, port } = await staticApp();
    await new Promise((resolve) => {
      http
        .get({ host: '127.0.0.1', port, path: '/big.bin' }, (res) => {
          res.once('data', () => {
            res.destroy();
            resolve();
          });
        })
        .on('error', resolve);
    });
    await delay(50);
    expect(app.listening).toBe(true);
    expect((await request(port, { path: '/hello.txt' })).text).toBe('0123456789');
  });

  it('serveStatic alias works', async () => {
    const { port } = await serve((app) => app.use(serveStatic.serveStatic(root)));
    expect(
      statusLine(
        await rawRequest(port, 'GET /hello.txt HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')
      )
    ).toBe('HTTP/1.1 200 OK');
  });
});
