// Checked with @types/node (tsconfig.test.json): Node's real request and
// response objects satisfy the structural types in types/index.d.ts.
import * as http from 'node:http';
import { Readable } from 'node:stream';
import { Context, Spark } from '@oxog/spark';

const app = new Spark();
http.createServer((req, res) => {
  const ctx = new Context(req, res, app);
  ctx.set('Content-Type', 'text/plain');
  void ctx.stream(Readable.from(['hello']));
});

app.get('/download', (ctx) => ctx.stream(Readable.from(['a', 'b'])));
