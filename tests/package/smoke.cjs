// Runs against the installed package archive (scripts/check-package.mjs).
'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const { Spark, Router, bodyParser, security, version } = require('@oxog/spark');
const pkg = require('@oxog/spark/package.json');

assert.equal(version, pkg.version);

const app = new Spark({ handleSignals: false });
const api = new Router();
api.post('/echo/:id', (ctx) => ctx.json({ id: ctx.params.id, body: ctx.body }));
app.use(security());
app.use(bodyParser());
app.use('/api', api.routes());

app.listen(0, '127.0.0.1', () => {
  const { port } = app.server.address();
  const req = http.request(
    {
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/api/echo/7',
      headers: { 'content-type': 'application/json' },
    },
    (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', async () => {
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
        assert.deepEqual(JSON.parse(data), { id: '7', body: { hello: 'world' } });
        await app.close();
        // The process must exit on its own: close() leaves no timers or listeners behind.
        console.log('CJS smoke test ok');
      });
    }
  );
  req.end(JSON.stringify({ hello: 'world' }));
});
