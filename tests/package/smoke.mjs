// Runs against the installed package archive (scripts/check-package.mjs).
import assert from 'node:assert/strict';
import http from 'node:http';
import spark, { Spark, rateLimit, Router } from '@oxog/spark';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
assert.equal(spark.Spark, Spark);
// ESM and CJS share one module instance (the package is a single CommonJS build)
assert.equal(require('@oxog/spark').Router, Router);

const app = new Spark({ handleSignals: false });
app.use(rateLimit({ max: 1, windowMs: 60_000 }));
app.get('/', (ctx) => ctx.text('ok'));

const get = (port) =>
  new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/' }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      })
      .on('error', reject);
  });

await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
const { port } = app.server.address();
assert.equal(await get(port), 200);
assert.equal(await get(port), 429);
await app.close();
console.log('ESM smoke test ok');
