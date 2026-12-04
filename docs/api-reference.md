# API Reference

Complete reference documentation for the Spark framework.

## Table of Contents

- [Application](#application)
- [Router](#router)
- [Context](#context)
- [Middleware](#middleware)
- [Built-in Middleware](#built-in-middleware)
- [Error Handling](#error-handling)

## Application

The main Spark application class.

### Constructor

```javascript
const app = new Spark(options);
```

#### Options

- `port` (number) - Default port for the server (default: `PORT` env or 3000)
- `host` (string) - Default host (default: `HOST` env or `127.0.0.1`)
- `https` (object) - TLS options; when set, an HTTPS server is created
- `settings` (object) - Request settings:
  - `trustProxy` (boolean) - Use `X-Forwarded-For` / `X-Real-IP` in `ctx.ip()`
  - `allowedRedirectDomains` (array) - External hosts `ctx.redirect()` may target
  - `allowOpenRedirects` (boolean) - Allow redirects to any host (not recommended)
- `shutdownTimeout` (number) - Milliseconds `close()` waits for in-flight requests before destroying connections (default: 10000)
- `handleSignals` (boolean) - Close gracefully on SIGTERM/SIGINT while listening (default: true)
- `exitOnUncaughtException` (boolean) - Exit with code 1 on an uncaught exception while listening (default: true)
- `exitOnUnhandledRejection` (boolean) - Exit with code 1 on an unhandled rejection while listening (default: false)

Security features (CORS, CSRF, rate limiting, security headers) are middleware;
register them with `app.use()` (see the Middleware Guide). Process listeners are
installed by `listen()` and removed by `close()`.

### Methods

#### `use(middleware)`

Add middleware to the application.

```javascript
app.use((ctx, next) => {
  console.log(`${ctx.method} ${ctx.path}`);
  return next();
});
```

#### `use(path, middleware)`

Add middleware for a specific path.

```javascript
app.use('/api', apiMiddleware);
```

#### `get(path, ...handlers)`

Register a GET route.

```javascript
app.get('/users', (ctx) => {
  ctx.json({ users: [] });
});
```

#### `post(path, ...handlers)`

Register a POST route.

```javascript
app.post('/users', (ctx) => {
  const user = ctx.body;
  ctx.status(201).json({ user });
});
```

#### `put(path, ...handlers)`

Register a PUT route.

```javascript
app.put('/users/:id', (ctx) => {
  const { id } = ctx.params;
  const user = ctx.body;
  ctx.json({ id, ...user });
});
```

#### `delete(path, ...handlers)`

Register a DELETE route.

```javascript
app.delete('/users/:id', (ctx) => {
  const { id } = ctx.params;
  ctx.status(204).end();
});
```

#### `listen(port, callback)`

Start the server.

```javascript
app.listen(3000, () => {
  console.log('Server running on port 3000');
});
```

#### `close()`

Stop accepting connections, let in-flight requests finish (connections still open after
`shutdownTimeout` ms are destroyed), then run the cleanup handlers (middleware `cleanup`
functions and `onShutdown()` handlers). Cleanup runs once per `listen()`/`close()` cycle.

```javascript
app.onShutdown(() => db.close());
await app.close();
```

## Router

Advanced routing system with support for parameters and middleware.

### Constructor

```javascript
const router = new Router();
```

### Methods

#### `get(path, ...handlers)`

Register a GET route on the router.

```javascript
router.get('/users/:id', (ctx) => {
  ctx.json({ id: ctx.params.id });
});
```

#### `post(path, ...handlers)`

Register a POST route on the router.

#### `put(path, ...handlers)`

Register a PUT route on the router.

#### `delete(path, ...handlers)`

Register a DELETE route on the router.

#### `use(middleware)`

Add middleware to the router.

```javascript
router.use((ctx, next) => {
  // Router-level middleware
  return next();
});
```

#### `routes()`

Get the router middleware function.

```javascript
app.use('/api', router.routes());
```

## Context

The request/response context object.

### Properties

#### `req`

The Node.js request object.

#### `res`

The Node.js response object.

#### `method`

The HTTP method (GET, POST, etc.).

#### `path`

The request path.

#### `query`

Parsed query string parameters.

```javascript
// GET /users?limit=10&offset=20
ctx.query.limit  // '10'
ctx.query.offset // '20'
```

#### `params`

Route parameters.

```javascript
// Route: /users/:id
// URL: /users/123
ctx.params.id // '123'
```

Parameter names consist of letters, digits and `_`, so other characters separate
parameters: `/flights/:from-:to` and `/files/:file.:ext` capture two values each
(`/files/a.tar.gz` → `{ file: 'a', ext: 'tar.gz' }`). `/:id?` makes the segment optional
and `*` captures the rest of the path as `ctx.params.wild`.

#### `body`

Parsed request body (requires body-parser middleware).

#### `headers`

Request headers.

#### `cookies`

Parsed cookies, in an object without a prototype (like `query`): every cookie name, including
`__proto__`, is an own property, and names that were not sent are `undefined`. Use
`Object.hasOwn(ctx.cookies, name)` rather than `ctx.cookies.hasOwnProperty(name)`.

#### `session`

Session object (requires session middleware).

### Methods

#### `get(headerName)`

Get a request header.

```javascript
const userAgent = ctx.get('user-agent');
```

#### `set(headerName, value)`

Set a response header.

```javascript
ctx.set('content-type', 'application/json');
```

#### `status(code)`

Set the response status code.

```javascript
ctx.status(404);
```

#### `json(data)`

Send a JSON response.

```javascript
ctx.json({ message: 'Hello World' });
```

#### `text(data)`

Send a text response.

```javascript
ctx.text('Hello World');
```

#### `html(data)`

Send an HTML response.

```javascript
ctx.html('<h1>Hello World</h1>');
```

#### `redirect(url, status)`

Redirect to a URL.

```javascript
ctx.redirect('/login'); // 302 redirect
ctx.redirect('/login', 301); // 301 redirect
```

#### `setCookie(name, value, options)`

Set a cookie.

```javascript
ctx.setCookie('session', 'abc123', {
  httpOnly: true,
  secure: true,
  maxAge: 3600000 // 1 hour
});
```

#### `clearCookie(name)`

Clear a cookie.

```javascript
ctx.clearCookie('session');
```

#### `accepts(types)`

Pick the best of `types` (a string or an array) for the request's `Accept` header, or
`false` when none is acceptable. Honours q-values (`q=0` excludes a type), wildcards
(`*/*`, `text/*`; the most specific matching range decides) and the shorthands `json`,
`html`, `text`, `form`, `multipart` and `xml`. The matching entry is returned as given;
without an `Accept` header the first type is returned.

```javascript
// Accept: text/html;q=0.5, application/json
ctx.accepts(['html', 'json']); // 'json'
```

#### `is(type)`

Whether the request `Content-Type` matches a media type, a wildcard (`text/*`) or a
shorthand (`json`, `form`, `multipart`, `text`, `html`, `xml`). Parameters such as
`charset` and letter case are ignored.

```javascript
// Content-Type: application/json; charset=utf-8
ctx.is('json'); // true
ctx.is('application/jsonp'); // false
```

## Middleware

Middleware functions have access to the context object and next function.

### Structure

```javascript
async function middleware(ctx, next) {
  // Do something before
  await next();
  // Do something after
}
```

### Error Handling

```javascript
async function errorHandler(ctx, next) {
  try {
    await next();
  } catch (error) {
    ctx.status(500).json({ error: error.message });
  }
}
```

## Built-in Middleware

### Body Parser

Parse request bodies.

```javascript
const { bodyParser } = require('@oxog/spark');

app.use(bodyParser({
  limit: '1mb',
  type: 'json'
}));
```

### CORS

Handle Cross-Origin Resource Sharing.

```javascript
const { cors } = require('@oxog/spark');

app.use(cors({
  origin: 'https://example.com',
  credentials: true
}));
```

### Session

Session management with auto-save.

```javascript
const { session } = require('@oxog/spark');

app.use(session({
  secret: 'your-secret-key',
  saveUninitialized: true,
  cookie: {
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production'
  }
}));
```

### Security

Security headers and protection.

```javascript
const { security } = require('@oxog/spark');

app.use(security({
  contentSecurityPolicy: true,
  xssProtection: true,
  noSniff: true
}));
```

### Rate Limiting

Request rate limiting.

```javascript
const { rateLimit } = require('@oxog/spark');

app.use(rateLimit({
  max: 100,
  windowMs: 60000, // 1 minute
  message: 'Too many requests'
}));
```

Options left out or passed as `undefined` use their defaults (`max: 100`, `windowMs: 900000`).
`windowMs` must be a positive finite number and `max` a number >= 0; other values throw a
`TypeError` when the middleware is created.

### Compression

Response compression.

```javascript
const { compression } = require('@oxog/spark');

app.use(compression({
  threshold: 1024,
  level: 6
}));
```

### Static Files

Serve static files.

```javascript
const { static: staticFiles } = require('@oxog/spark');

app.use('/public', staticFiles({
  root: './public',
  maxAge: 86400000 // 1 day
}));
```

### Logger

Request logging.

```javascript
const { logger } = require('@oxog/spark');

app.use(logger({
  format: ':method :url :status :response-time ms'
}));
```

### Health Check

Health monitoring endpoints.

```javascript
const { healthCheck: health } = require('@oxog/spark');

app.use('/health', health({
  path: '/health',
  checks: {
    database: () => checkDatabase(),
    redis: () => checkRedis()
  }
}));
```

`timeout` (default `5000` ms) bounds each custom check; `Infinity` (or more than ~24.8 days) means no
timeout, and a value that is not a positive number throws a `TypeError`.

## Error Handling

### Custom Error Classes

```javascript
class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
  }
}
```

### Global Error Handler

```javascript
app.use(async (ctx, next) => {
  try {
    await next();
  } catch (error) {
    ctx.status(error.status || 500);
    ctx.json({
      error: {
        message: error.message,
        name: error.name,
        ...(process.env.NODE_ENV === 'development' && { stack: error.stack })
      }
    });
  }
});
```

### Error Events

```javascript
app.on('error', (error, ctx) => {
  console.error('Application error:', error);
  // Log to external service
});
```

## TypeScript Support

Full TypeScript definitions are included.

```typescript
import { Spark, Router, Context } from '@oxog/spark';

const app = new Spark();

app.get('/', (ctx: Context) => {
  ctx.json({ message: 'Hello TypeScript!' });
});
```

## Examples

### Complete API Server

```javascript
const { Spark, Router } = require('@oxog/spark');

const app = new Spark();
const api = new Router();

// Middleware
app.use(require('@oxog/spark').logger());
app.use(require('@oxog/spark').cors());
app.use(require('@oxog/spark').bodyParser());

// Routes
api.get('/users', (ctx) => {
  ctx.json({ users: [] });
});

api.post('/users', (ctx) => {
  const user = ctx.body;
  ctx.status(201).json({ user });
});

// Mount router
app.use('/api/v1', api.routes());

// Start server
app.listen(3000);
```

### Authentication Example

```javascript
const { Spark, Router } = require('@oxog/spark');

const app = new Spark();
const api = new Router();

// Session middleware
app.use(require('@oxog/spark').session({
  secret: 'your-secret-key',
  saveUninitialized: true
}));

// Authentication middleware
function requireAuth(ctx, next) {
  if (!ctx.session.userId) {
    return ctx.status(401).json({ error: 'Authentication required' });
  }
  return next();
}

// Login
api.post('/auth/login', (ctx) => {
  const { email, password } = ctx.body;
  
  if (authenticate(email, password)) {
    ctx.session.userId = user.id;
    ctx.json({ success: true });
  } else {
    ctx.status(401).json({ error: 'Invalid credentials' });
  }
});

// Protected route
api.get('/profile', requireAuth, (ctx) => {
  const user = getUserById(ctx.session.userId);
  ctx.json({ user });
});

app.use('/api', api.routes());
app.listen(3000);
```