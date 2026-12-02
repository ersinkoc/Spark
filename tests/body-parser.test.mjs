import { describe, it, expect } from 'vitest';
import http from 'node:http';
import zlib from 'node:zlib';
import { spark, serve, request, delay } from './helpers.mjs';

const { bodyParser } = spark;
const echo = (app) =>
  app.post('/echo', (ctx) =>
    ctx.json({ body: ctx.body ?? null, isBuffer: Buffer.isBuffer(ctx.body) })
  );

function multipart(boundary, parts) {
  const chunks = [];
  for (const part of parts) {
    let header = `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"`;
    if (part.filename !== undefined) header += `; filename="${part.filename}"`;
    header += '\r\n';
    if (part.type) header += `Content-Type: ${part.type}\r\n`;
    chunks.push(
      Buffer.from(`${header}\r\n`),
      Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data),
      Buffer.from('\r\n')
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

describe('bodyParser', () => {
  it('parses JSON, urlencoded and text bodies', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser());
      echo(app);
    });
    const json = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: '{"a":1,"b":[true,null]}',
    });
    expect(json.json().body).toEqual({ a: 1, b: [true, null] });

    const vendor = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'application/vnd.api+json' },
      body: '{"v":1}',
    });
    expect(vendor.json().body).toEqual({ v: 1 });

    const form = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'name=Jos%C3%A9&tags=a&tags=b',
    });
    expect(form.json().body).toEqual({ name: 'José', tags: ['a', 'b'] });

    const text = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'text/plain' },
      body: 'héllo',
    });
    expect(text.json().body).toBe('héllo');
  });

  it('leaves GET requests, bodiless requests and unknown types alone', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser());
      app.all('/echo', (ctx) => ctx.json({ body: ctx.body }));
    });
    expect((await request(port, { method: 'DELETE', path: '/echo' })).json()).toEqual({
      body: null,
    });
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/echo',
          headers: { 'content-type': 'application/xml' },
          body: '<a/>',
        })
      ).json()
    ).toEqual({ body: null });
    expect((await request(port, { path: '/echo' })).json()).toEqual({ body: null });
  });

  it('bodyParser.json() skips bodiless requests and other content types (previously 400)', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser.json());
      app.delete('/item', (ctx) => ctx.json({ deleted: true }));
      app.post('/item', (ctx) => ctx.json({ body: ctx.body }));
    });
    expect((await request(port, { method: 'DELETE', path: '/item' })).json()).toEqual({
      deleted: true,
    });
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/item',
          headers: { 'content-type': 'text/plain' },
          body: 'not json',
        })
      ).json()
    ).toEqual({ body: null });
    // A body without Content-Type is parsed as the configured type
    expect(
      (await request(port, { method: 'POST', path: '/item', body: '{"x":1}' })).json()
    ).toEqual({ body: { x: 1 } });
  });

  it('json/urlencoded/text/raw helpers parse their own types', async () => {
    const { port } = await serve((app) => {
      app.use('/json', bodyParser.json());
      app.use('/form', bodyParser.urlencoded());
      app.use('/text', bodyParser.text());
      app.use('/raw', bodyParser.raw());
      app.post('/*', (ctx) =>
        ctx.json({ body: Buffer.isBuffer(ctx.body) ? ctx.body.toString('hex') : ctx.body })
      );
    });
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/form',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: 'a=1',
        })
      ).json().body
    ).toEqual({ a: '1' });
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/text',
          headers: { 'content-type': 'text/csv' },
          body: 'a,b',
        })
      ).json().body
    ).toBe('a,b');
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/raw',
          headers: { 'content-type': 'application/octet-stream' },
          body: Buffer.from([0, 255]),
        })
      ).json().body
    ).toBe('00ff');
  });

  it('rejects invalid JSON and over-deep JSON with 400', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser());
      echo(app);
    });
    const bad = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'application/json' },
      body: '{"a":',
    });
    expect(bad.status).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'Bad Request' });
    expect(bad.json().message).toMatch(/^Invalid JSON/);

    const deep = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'application/json' },
      body: '['.repeat(50) + ']'.repeat(50),
    });
    expect(deep.status).toBe(400);
    expect(deep.json().message).toMatch(/depth/);
  });

  it('drops __proto__ keys from JSON and never pollutes Object.prototype', async () => {
    let merged;
    const { port } = await serve((app) => {
      app.use(bodyParser());
      app.post('/merge', (ctx) => {
        merged = Object.assign({}, ctx.body, ctx.body.nested);
        ctx.json({ keys: Object.keys(ctx.body) });
      });
    });
    const payload =
      '{"__proto__":{"polluted":true},"nested":{"__proto__":{"admin":true}},"constructor":{"prototype":{"evil":true}},"ok":1}';
    const res = await request(port, {
      method: 'POST',
      path: '/merge',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(res.status).toBe(200);
    expect(res.json().keys).toEqual(['nested', 'constructor', 'ok']);
    expect({}.polluted).toBeUndefined();
    expect({}.admin).toBeUndefined();
    expect({}.evil).toBeUndefined();
    expect(merged.polluted).toBeUndefined();
    expect(merged.admin).toBeUndefined();
  });

  it('keeps urlencoded and query __proto__ keys from polluting prototypes', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser());
      app.post('/form', (ctx) =>
        ctx.json({ proto: Object.getPrototypeOf(ctx.body), query: Object.keys(ctx.query) })
      );
    });
    const res = await request(port, {
      method: 'POST',
      path: '/form?__proto__[x]=1&constructor=2&ok=3',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: '__proto__[polluted]=1&a=2',
    });
    expect(res.json()).toEqual({ proto: null, query: ['ok'] });
    expect({}.polluted).toBeUndefined();
    expect({}.x).toBeUndefined();
  });

  it('rejects a body over the Content-Length limit with 413', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser({ limit: 100 }));
      echo(app);
    });
    const res = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ a: 'x'.repeat(200) }),
    });
    expect(res.status).toBe(413);
    expect(res.headers.connection).toBe('close');
  });

  it('rejects a chunked body over the limit with 413 (previously 400)', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser({ limit: 100 }));
      echo(app);
    });
    const res = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      body: [JSON.stringify({ a: 'x'.repeat(80) }), 'x'.repeat(80)],
    });
    expect(res.status).toBe(413);
    expect(res.json()).toEqual({ error: 'Request entity too large' });
  });

  it('accepts size strings for limit (previously ignored)', async () => {
    expect(bodyParser.parseLimit('10kb')).toBe(10240);
    expect(bodyParser.parseLimit('1.5mb')).toBe(1572864);
    expect(bodyParser.parseLimit(undefined)).toBe(1048576);
    expect(bodyParser.parseLimit(0)).toBe(0);
    expect(() => bodyParser.parseLimit('lots')).toThrow('Invalid body size limit');
    const { port } = await serve((app) => {
      app.use(bodyParser({ limit: '10b' }));
      echo(app);
    });
    const res = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ a: 'x'.repeat(200) }),
    });
    expect(res.status).toBe(413);
  });

  it('decompresses gzip/deflate/br bodies and applies the limit after decompression', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser({ limit: 1024 }));
      echo(app);
    });
    const json = JSON.stringify({ hello: 'world' });
    for (const [encoding, data] of [
      ['gzip', zlib.gzipSync(json)],
      ['deflate', zlib.deflateSync(json)],
      ['br', zlib.brotliCompressSync(json)],
    ]) {
      const res = await request(port, {
        method: 'POST',
        path: '/echo',
        headers: { 'content-type': 'application/json', 'content-encoding': encoding },
        body: data,
      });
      expect(res.json().body, encoding).toEqual({ hello: 'world' });
    }
    // 1 MB of zeros compresses to ~1 KB: a decompression bomb must hit the limit
    const bomb = zlib.gzipSync(JSON.stringify({ a: '0'.repeat(1024 * 1024) }));
    expect(bomb.length).toBeLessThan(5000);
    const res = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
      body: bomb,
    });
    expect(res.status).toBe(413);
  });

  it('answers 415 for unsupported encodings and when inflate is disabled, 400 for corrupt gzip', async () => {
    const { port } = await serve((app) => {
      app.use('/strict', bodyParser({ inflate: false }));
      app.use('/auto', bodyParser());
      app.post('/*', (ctx) => ctx.json({ body: ctx.body }));
    });
    const gz = zlib.gzipSync('{"a":1}');
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/strict',
          headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
          body: gz,
        })
      ).status
    ).toBe(415);
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/auto',
          headers: { 'content-type': 'application/json', 'content-encoding': 'compress' },
          body: 'x',
        })
      ).status
    ).toBe(415);
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/auto',
          headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
          body: 'not gzip',
        })
      ).status
    ).toBe(400);
  });

  it('parses multipart uploads byte-for-byte and decodes UTF-8 fields', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser());
      app.post('/upload', (ctx) =>
        ctx.json({
          fields: ctx.body,
          file: { ...ctx.files.file, data: ctx.files.file.data.toString('hex') },
        })
      );
    });
    const binary = Buffer.from([0x00, 0xff, 0x80, 0x41, 0x0d, 0x0a, 0xc3]);
    const boundary = 'XyZ123';
    const body = multipart(boundary, [
      { name: 'title', data: 'José ☃' },
      { name: '__proto__', data: 'evil' },
      {
        name: 'file',
        filename: '../../etc/pässwd.bin',
        type: 'application/octet-stream',
        data: binary,
      },
    ]);
    const res = await request(port, {
      method: 'POST',
      path: '/upload',
      headers: { 'content-type': `multipart/form-data; boundary="${boundary}"` },
      body,
    });
    expect(res.status).toBe(200);
    expect(res.json()).toEqual({
      fields: { title: 'José ☃' },
      file: {
        filename: 'etcpässwd.bin',
        contentType: 'application/octet-stream',
        size: 7,
        data: '00ff80410d0ac3',
      },
    });
  });

  it('rejects multipart without a boundary', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser());
      echo(app);
    });
    const res = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'multipart/form-data' },
      body: 'x',
    });
    expect(res.status).toBe(400);
  });

  it('does not turn errors from later handlers into 400s (previously leaked the message)', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser());
      app.use(() => {
        throw new Error('db password=hunter2');
      });
    });
    const res = await request(port, {
      method: 'POST',
      path: '/x',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('hunter2');
  });

  it('runs verify() and rejects with 400 when it throws', async () => {
    const { port } = await serve((app) => {
      app.use(
        bodyParser({
          verify: (req, res, body) => {
            if (body.forbidden) throw new Error('verification failed');
          },
        })
      );
      echo(app);
    });
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/echo',
          headers: { 'content-type': 'application/json' },
          body: '{"ok":1}',
        })
      ).status
    ).toBe(200);
    const res = await request(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'content-type': 'application/json' },
      body: '{"forbidden":1}',
    });
    expect(res.status).toBe(400);
    expect(res.json().message).toBe('verification failed');
  });

  it('streams a large upload within the limit', async () => {
    const { port } = await serve((app) => {
      app.use(bodyParser.raw({ limit: '8mb' }));
      app.post('/big', (ctx) =>
        ctx.json({ size: ctx.body.length, last: ctx.body[ctx.body.length - 1] })
      );
    });
    const chunk = Buffer.alloc(64 * 1024, 7);
    const chunks = Array.from({ length: 80 }, () => chunk); // 5 MB
    const res = await request(port, {
      method: 'POST',
      path: '/big',
      headers: { 'content-type': 'application/octet-stream', 'transfer-encoding': 'chunked' },
      body: chunks,
    });
    expect(res.json()).toEqual({ size: 80 * 64 * 1024, last: 7 });
  });

  it('survives a client aborting mid-upload', async () => {
    const reached = [];
    const { app, port } = await serve((app) => {
      app.use(bodyParser.raw());
      app.post('/upload', (ctx) => {
        reached.push('handler');
        ctx.json({ size: ctx.body.length });
      });
    });
    await new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/upload',
        headers: { 'content-type': 'application/octet-stream', 'content-length': 100000 },
      });
      req.on('error', () => resolve());
      req.write(Buffer.alloc(1000));
      setTimeout(() => {
        req.destroy();
        resolve();
      }, 50);
    });
    await delay(100);
    expect(reached).toEqual([]);
    expect(app.listening).toBe(true);
    expect(
      (
        await request(port, {
          method: 'POST',
          path: '/upload',
          headers: { 'content-type': 'application/octet-stream' },
          body: 'abc',
        })
      ).json()
    ).toEqual({ size: 3 });
  });
});
