import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spark, serve, request, cookieHeader, delay } from './helpers.mjs';

const { session } = spark;

const sessionApp = (options = {}) =>
  serve((app) => {
    app.use(session({ secret: 'test-secret', ...options }));
    app.get('/set', async (ctx) => {
      ctx.session.userId = Number(ctx.query.id || 1);
      await ctx.json({ ok: true, isNew: ctx.session.isNew });
    });
    app.get('/get', (ctx) => ctx.json({ userId: ctx.session.userId ?? null, id: ctx.session.id }));
    app.get('/logout', async (ctx) => {
      await ctx.session.destroy();
      ctx.json({ out: true });
    });
    app.get('/regenerate', async (ctx) => {
      const before = ctx.session.id;
      await ctx.session.regenerate();
      ctx.session.fresh = true;
      ctx.json({ changed: before !== ctx.session.id });
    });
    app.get('/text', (ctx) => {
      ctx.session.viaText = true;
      ctx.text('saved');
    });
  });

describe('session', () => {
  it('requires a secret', () => {
    expect(() => session()).toThrow(/secret is required/);
  });

  it('round-trips data through a signed, HttpOnly cookie, keeping default flags when cookie options are partial', async () => {
    // Previously { cookie: { maxAge } } dropped HttpOnly, SameSite and Path
    const { port } = await sessionApp({ cookie: { maxAge: 60000 } });
    const set = await request(port, { path: '/set?id=7' });
    expect(set.json()).toEqual({ ok: true, isNew: true });
    const setCookie = set.headers['set-cookie'][0];
    expect(setCookie).toMatch(
      /^connect\.sid=[a-f0-9]{64}\.[\w-]+; Path=\/; Max-Age=60; HttpOnly; SameSite=Lax$/
    );
    const cookie = cookieHeader(set);
    expect((await request(port, { path: '/get', headers: { cookie } })).json().userId).toBe(7);
  });

  it('keeps the default cookie flags for cookie options passed as undefined', async () => {
    const { port } = await sessionApp({ cookie: { httpOnly: undefined, sameSite: undefined } });
    const setCookie = (await request(port, { path: '/set?id=7' })).headers['set-cookie'][0];
    expect(setCookie).toMatch(/; Path=\/; Max-Age=86400; HttpOnly; SameSite=Lax$/);
  });

  it('saves sessions modified before ctx.text()/ctx.send()', async () => {
    const { port } = await sessionApp();
    const res = await request(port, { path: '/text' });
    expect(res.text).toBe('saved');
    expect(res.headers['set-cookie']).toHaveLength(1);
  });

  it('ignores tampered or unsigned session cookies', async () => {
    const { port } = await sessionApp();
    const cookie = cookieHeader(await request(port, { path: '/set?id=7' }));
    const [name, value] = cookie.split('=');
    const [id] = value.split('.');
    for (const forged of [
      `${name}=${id}`,
      `${name}=${id}.forged`,
      `${name}=${id.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'))}.${value.split('.')[1]}`,
    ]) {
      expect(
        (await request(port, { path: '/get', headers: { cookie: forged } })).json().userId,
        forged
      ).toBeNull();
    }
  });

  it('keeps sessions whose maxAge exceeds the setTimeout limit (previously expired immediately)', async () => {
    const { port } = await sessionApp({ cookie: { maxAge: 30 * 24 * 60 * 60 * 1000 } });
    const cookie = cookieHeader(await request(port, { path: '/set?id=3' }));
    await delay(30);
    expect((await request(port, { path: '/get', headers: { cookie } })).json().userId).toBe(3);
  });

  it('expires sessions after maxAge', async () => {
    const { port } = await sessionApp({ cookie: { maxAge: 50 } });
    const cookie = cookieHeader(await request(port, { path: '/set?id=3' }));
    await delay(80);
    expect((await request(port, { path: '/get', headers: { cookie } })).json().userId).toBeNull();
  });

  it('MemoryStore timers do not keep the process alive', async () => {
    const store = new session.MemoryStore();
    await store.set('id', { a: 1 }, 60000);
    expect(store.timers.get('id').hasRef()).toBe(false);
    await store.set('long', { a: 1 }, 40 * 24 * 60 * 60 * 1000);
    expect(await store.get('long')).toEqual({ a: 1 });
    expect(await store.length()).toBe(2);
    expect(Object.keys(await store.all())).toEqual(['id', 'long']);
    await store.clear();
    expect(await store.length()).toBe(0);
  });

  it('destroy() clears the cookie and regenerate() issues a new id', async () => {
    const { port } = await sessionApp();
    const cookie = cookieHeader(await request(port, { path: '/set' }));
    const out = await request(port, { path: '/logout', headers: { cookie } });
    expect(out.headers['set-cookie'][0]).toMatch(
      /^connect\.sid=; Path=\/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0$/
    );
    expect((await request(port, { path: '/get', headers: { cookie } })).json().userId).toBeNull();

    const cookie2 = cookieHeader(await request(port, { path: '/set' }));
    const regen = await request(port, { path: '/regenerate', headers: { cookie: cookie2 } });
    expect(regen.json()).toEqual({ changed: true });
    expect(cookieHeader(regen)).not.toBe(cookie2);
  });

  it('turns a failing store into a 500 instead of a hanging request', async () => {
    const store = new session.MemoryStore();
    store.set = async () => {
      throw new Error('store offline');
    };
    const { port, app } = await sessionApp({ store });
    const res = await request(port, { path: '/set', timeout: 2000 });
    expect(res.status).toBe(500);
    expect(app.errors.map((e) => e.message)).toEqual(['store offline']);
  });

  it('saveUninitialized and rolling control when cookies are sent', async () => {
    const plain = await sessionApp();
    expect((await request(plain.port, { path: '/get' })).headers['set-cookie']).toBeUndefined();
    const eager = await sessionApp({ saveUninitialized: true });
    expect((await request(eager.port, { path: '/get' })).headers['set-cookie']).toHaveLength(1);
    const rolling = await sessionApp({ rolling: true });
    const cookie = cookieHeader(await request(rolling.port, { path: '/set' }));
    expect(
      (await request(rolling.port, { path: '/get', headers: { cookie } })).headers['set-cookie']
    ).toHaveLength(1);
  });

  it('FileStore persists sessions and rejects path-like ids', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-sessions-'));
    try {
      const store = new session.FileStore({ path: dir });
      await store.set('abc', { n: 1 }, 60000);
      expect(await store.get('abc')).toEqual({ n: 1 });
      expect(await store.length()).toBe(1);
      expect(await store.all()).toEqual({ abc: { n: 1 } });
      await store.set('old', { n: 2 }, -1);
      expect(await store.get('old')).toBeNull();
      expect(() => store.getFilePath('../etc/passwd')).toThrow('Invalid session ID format');
      await store.destroy('abc');
      await store.clear();
      expect(await store.length()).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
