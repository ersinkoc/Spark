# Security Best Practices

This guide covers security best practices when using the Spark Framework.

## Default Security Settings

Secure defaults:

- The server binds to `127.0.0.1` unless you pass a host
- `cors()` allows no origin unless you configure one
- `session()` and `security.csrf()` refuse to start without a secret
- Error responses hide 5xx messages and stack traces unless `NODE_ENV=development`
- `ctx.redirect()` refuses external hosts unless `settings.allowedRedirectDomains` lists them
- `static()` refuses `..`, encoded traversal and null bytes, and hides dotfiles

Nothing is enabled implicitly: add the protections you need as middleware.

```javascript
const { Spark, security, cors, rateLimit, bodyParser, session } = require('@oxog/spark');

const app = new Spark({ settings: { trustProxy: true } });
app.use(security());                                   // security headers
app.use(cors({ origin: ['https://app.example.com'] })); // CORS whitelist
app.use(rateLimit({ max: 100, windowMs: 60000 }));     // 429 after 100 req/min per IP
app.use(bodyParser({ limit: '1mb' }));                 // 413 above 1 MB
app.use(session({ secret: process.env.SESSION_SECRET }));
app.use(security.csrf({ secret: process.env.CSRF_SECRET }));

app.get('/form', (ctx) => ctx.json({ csrfToken: ctx.csrfToken() }));
// State-changing requests must send the token in `x-csrf-token` or `_csrf`.
```

## Essential Security Measures

### 1. Always Use HTTPS
```javascript
// Redirect HTTP to HTTPS
app.use(async (ctx, next) => {
  if (!ctx.secure() && process.env.NODE_ENV === 'production') {
    return ctx.redirect(`https://${ctx.host()}${ctx.originalUrl}`);
  }
  await next();
});
```

### 2. Set Strong Session Secrets
```javascript
app.use(session({
  secret: process.env.SESSION_SECRET, // Use environment variable
  cookie: {
    secure: true, // HTTPS only
    httpOnly: true,
    sameSite: 'strict'
  }
}));
```

### 3. Validate All Input
```javascript
app.post('/api/users', async (ctx) => {
  const { email, password } = ctx.body;
  
  // Validate email format
  if (!isValidEmail(email)) {
    return ctx.status(400).json({ error: 'Invalid email' });
  }
  
  // Validate password strength
  if (password.length < 8) {
    return ctx.status(400).json({ error: 'Password too short' });
  }
});
```

### 4. Enable Security Headers
```javascript
app.use(security({
  contentSecurityPolicy: {
    'default-src': ["'self'"],
    'script-src': ["'self'", "'unsafe-inline'"]
  },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true
  }
}));
```

### 5. Implement Rate Limiting
```javascript
// Different limits for different endpoints
const strictLimit = rateLimit({ max: 5, windowMs: 15 * 60 * 1000 });
const normalLimit = rateLimit({ max: 100, windowMs: 15 * 60 * 1000 });

app.use('/api/auth', strictLimit);
app.use('/api', normalLimit);
```

## Environment Variables

Never hardcode sensitive information:

```javascript
// .env file
SESSION_SECRET=your-secret-here
DATABASE_URL=postgresql://...
API_KEY=your-api-key

// Usage
require('dotenv').config();

const app = new App({
  port: process.env.PORT || 3000
});
```
