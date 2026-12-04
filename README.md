# ⚡ Spark

A fast, lightweight, and zero-dependency Node.js web framework built for performance and simplicity.

[![npm version](https://badge.fury.io/js/@oxog/spark.svg)](https://badge.fury.io/js/@oxog/spark)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D18-brightgreen)](https://nodejs.org/)

## 🚀 Features

- **Zero Dependencies** - No external dependencies, pure Node.js
- **High Performance** - Built for speed with optimized request handling
- **Middleware Support** - Express-like middleware system
- **Advanced Router** - Powerful routing with parameter support
- **Session Management** - Built-in session handling with auto-save
- **Security First** - CORS, CSRF, rate limiting, and security headers
- **TypeScript Support** - Full TypeScript definitions included
- **Memory Efficient** - Optimized for low memory usage
- **Easy to Use** - Simple, intuitive API

## 📦 Installation

### Prerequisites

- Node.js >= 18

```bash
npm install @oxog/spark
```

## 🌟 Quick Start

```javascript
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
```

## 📚 Documentation

### 🎯 **Quick Links**
- **[📖 Complete Documentation](docs/README.md)** - Full documentation index
- **[🚀 Getting Started](docs/getting-started.md)** - Quick start guide
- **[📋 API Reference](docs/api-reference.md)** - Complete API documentation
- **[🔧 Middleware Guide](docs/middleware-guide.md)** - Comprehensive middleware guide

### 📈 **Learning Path**
- **[🟢 Beginner Level](docs/beginner/)** - Start here if you're new to Spark
- **[🟡 Intermediate Level](docs/intermediate/)** - Build sophisticated applications
- **[🔴 Expert Level](docs/expert/)** - Master advanced patterns and architecture

### 🛡️ **Production Ready**
- **[Security Best Practices](docs/security-best-practices.md)** - Security guidelines
- **[Deployment Guide](docs/deployment.md)** - Production deployment instructions

## 🔧 Core Components

### Application
The main Spark application class that handles server lifecycle, middleware, and routing.

Errors thrown by your route handlers and middleware become an error response (`500` unless the
error carries a 4xx/5xx `status`) and an `'error'` event on the app, which logs them by default.
An `'error'` listener that throws is printed with `console.error`; the response and the other
listeners are not affected. A cleanup handler that fails during `close()` is logged and the
others still run.

### Router
Advanced routing system with support for parameters, middleware, and nested routes.

### Context
Request/response context object with helper methods for common operations.

### Middleware
Extensible middleware system with built-in middleware for common tasks.

## 🛠️ Built-in Middleware

- **Body Parser** - Parse JSON, form data, and text
- **CORS** - Cross-origin resource sharing
- **Session** - Session management with auto-save functionality
- **Security** - Security headers and protection
- **Rate Limiting** - Request rate limiting
- **Compression** - Response compression
- **Static Files** - Static file serving
- **Logger** - Request logging
- **Health Check** - Health monitoring endpoints

## 📊 Performance

Spark is designed for high performance with minimal overhead:

- **~4000 req/sec** on standard hardware
- **<1ms** average response time
- **<50MB** memory footprint
- **Zero** external dependencies

## 🏗️ Architecture

```
┌─────────────────┐
│   Application   │
├─────────────────┤
│   Middleware    │
├─────────────────┤
│     Router      │
├─────────────────┤
│    Context      │
├─────────────────┤
│   HTTP Server   │
└─────────────────┘
```

## 🔒 Security

Security features are middleware you register with `app.use()`; constructor
options do not enable them.

```javascript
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
```

What is enforced (each item is covered by tests that make real HTTP requests):

- **Headers**: `ctx.set()` and cookies reject CR/LF/NUL, so handlers cannot be tricked into header injection
- **Bodies**: size limits (Content-Length, chunked and decompressed), JSON depth limit, `__proto__` keys dropped
- **CSRF**: tokens are bound to the client (session or an HttpOnly SameSite=Strict cookie) and only accepted from the `x-csrf-token` header or `_csrf` body field
- **Redirects**: `ctx.redirect()` refuses other hosts (including `//host` and `/\host`) unless `settings.allowedRedirectDomains` lists them
- **Errors**: 5xx messages and stack traces are only sent when `NODE_ENV=development`
- **XSS**: `security.xssProtection()` escapes `ctx.html()` and JSON string values

## 🔄 Streaming and Shutdown

```javascript
// Stream a response with backpressure (the source is destroyed if the client disconnects)
app.get('/export', (ctx) => {
  ctx.set('Content-Type', 'text/csv');
  return ctx.stream(fs.createReadStream('export.csv'));
});

// Stop accepting connections, finish in-flight requests, close idle keep-alive
// sockets, and destroy whatever is still open after `shutdownTimeout` ms (default 10000)
await app.close();
```

While listening, the app closes gracefully on SIGTERM/SIGINT (`handleSignals: false`
to opt out) and exits with code 1 after an uncaught exception
(`exitOnUncaughtException: false` to opt out). These process listeners are removed by `close()`.

## 🧪 Testing

```bash
npm test               # test suite (real HTTP servers on ephemeral ports)
npm run test:coverage  # with enforced coverage thresholds
npm run check          # lint + typecheck + coverage
npm run test:package   # pack, install and smoke-test the published archive
npm run benchmark      # performance benchmark
```

## 📈 Examples

### Basic API
```javascript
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
```

### With Middleware
```javascript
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
```

### E-commerce API with Sessions
```javascript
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
```

## 🤝 Contributing

Contributions are welcome! Please read our [Contributing Guide](CONTRIBUTING.md) for details.

## 📄 License

MIT License - see the [LICENSE](LICENSE) file for details.

## 🔗 Links

- [Documentation](docs/)
- [Examples](examples/)
- [Issues](https://github.com/ersinkoc/Spark/issues)
- [Changelog](CHANGELOG.md)

## 🌟 Support

If you find Spark useful, please consider giving it a star on GitHub!

---

Built with ❤️ by the Spark team