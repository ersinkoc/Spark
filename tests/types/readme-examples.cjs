// README examples, verbatim, type-checked the way a JavaScript project with `checkJs` and
// `strict` sees them: `require('@oxog/spark')` resolves through the package's own "exports"
// to types/index.d.ts (tsconfig.test.json). Each ```javascript block of README.md is
// reproduced between `README` markers inside its own function; names an example takes for
// granted are parameters of that function. tests/readme/readme-examples.test.mjs runs the
// same blocks and fails when this file and the README drift apart.
'use strict';

const fs = require('node:fs');

function quickStart() {
  // README:begin
  const { Spark } = require('@oxog/spark');

  const app = new Spark({
    port: 3000,
    host: '0.0.0.0'
  });

  app.get('/', (ctx) => {
    ctx.json({ message: 'Welcome to Spark!' });
  });

  app.listen(() => {
    console.log(`Server is running at http://localhost:3000`);
  });
  // README:end
}

function securityExample() {
  // README:begin
  const { Spark, security, cors, rateLimit, bodyParser, session, static: serveStatic } = require('@oxog/spark');

  const app = new Spark({ settings: { trustProxy: true } }); // behind a proxy
  app.use(security());                                    // CSP, HSTS, X-Frame-Options, nosniff, ...
  app.use(cors({ origin: ['https://app.example.com'] }));  // whitelist; sends Vary: Origin
  app.use(rateLimit({ max: 100, windowMs: 60000 }));      // 429 + Retry-After per client IP
  app.use(bodyParser({ limit: '1mb' }));                  // 413 above the limit, also for chunked/gzip bodies
  const sessionSecret = process.env.SESSION_SECRET;
  const csrfSecret = process.env.CSRF_SECRET;
  if (!sessionSecret || !csrfSecret) throw new Error('SESSION_SECRET and CSRF_SECRET must be set');
  app.use(session({ secret: sessionSecret }));
  app.use(security.csrf({ secret: csrfSecret }));        // per-client tokens
  app.use(serveStatic('./public'));                       // blocks ../, %2e%2e%2f, null bytes, dotfiles

  app.get('/form', (ctx) => ctx.json({ csrfToken: security.csrfToken(ctx) }));
  // README:end
}

/** @param {import('@oxog/spark').Spark} app */
async function streamingAndShutdown(app) {
  // README:begin
  // Stream a response with backpressure (the source is destroyed if the client disconnects)
  app.get('/export', (ctx) => {
    ctx.set('Content-Type', 'text/csv');
    return ctx.stream(fs.createReadStream('export.csv'));
  });

  // Stop accepting connections, finish in-flight requests, close idle keep-alive
  // sockets, and destroy whatever is still open after `shutdownTimeout` ms (default 10000)
  await app.close();
  // README:end
}

function basicApi() {
  // README:begin
  const { Spark } = require('@oxog/spark');

  const app = new Spark();

  app.get('/users', (ctx) => {
    ctx.json([
      { id: 1, name: 'John Doe' },
      { id: 2, name: 'Jane Smith' }
    ]);
  });

  app.get('/users/:id', (ctx) => {
    const { id } = ctx.params;
    ctx.json({ id, name: 'User ' + id });
  });

  app.listen(3000);
  // README:end
}

function withMiddleware() {
  // README:begin
  const { Spark, middleware } = require('@oxog/spark');

  const app = new Spark();

  // Global middleware
  app.use(middleware.logger());
  app.use(middleware.cors({
    origin: 'https://example.com'
  }));

  // Route-specific middleware
  /** @type {import('@oxog/spark').Middleware} */
  const auth = (ctx, next) => {
    const token = ctx.get('Authorization');
    if (!token || token !== 'Bearer valid-token') {
      return ctx.status(401).json({ error: 'Unauthorized' });
    }
    return next();
  };

  app.get('/protected', auth, (ctx) => {
    ctx.json({ message: 'This is a protected route.' });
  });

  app.listen(3000);
  // README:end
}

/**
 * @param {(email: string, password: string) => boolean} authenticate
 * @param {{ id: number }} user
 * @param {import('@oxog/spark').Middleware} requireAuth
 * @param {(userId: number) => unknown[]} getOrdersByUser
 */
function ecommerce(authenticate, user, requireAuth, getOrdersByUser) {
  // README:begin
  const { Spark, Router, bodyParser, session } = require('@oxog/spark');

  const app = new Spark();
  const api = new Router();

  app.use(bodyParser());

  // Session middleware with auto-save
  app.use(session({
    secret: 'your-secret-key',
    saveUninitialized: true,
    cookie: {
      maxAge: 24 * 60 * 60 * 1000, // 24 hours (milliseconds)
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production'
    }
  }));

  // Authentication
  api.post('/auth/login', (ctx) => {
    const { email, password } = ctx.body;
    
    if (ctx.session && authenticate(email, password)) {
      ctx.session.userId = user.id; // Auto-saved immediately
      ctx.json({ success: true });
    } else {
      ctx.status(401).json({ error: 'Invalid credentials' });
    }
  });

  // Protected routes
  api.get('/orders', requireAuth, (ctx) => {
    const orders = getOrdersByUser(ctx.session?.userId);
    ctx.json({ orders });
  });

  app.use('/api', api.routes());
  app.listen(3000);
  // README:end
}

module.exports = { quickStart, securityExample, streamingAndShutdown, basicApi, withMiddleware, ecommerce };
