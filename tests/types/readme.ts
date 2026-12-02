// Compile-time checks: README examples and the public API typed against
// types/index.d.ts (resolved through the package's own "exports").
import spark, {
  Spark,
  Router,
  type Context,
  type Middleware,
  bodyParser,
  cors,
  middleware,
  rateLimit,
  security,
  session,
  serveStatic,
  createError,
  errors,
  version,
} from '@oxog/spark';

declare const console: { log(...args: unknown[]): void };

// Quick Start
const app = new Spark({ port: 3000, host: '0.0.0.0' });
app.get('/', (ctx) => {
  ctx.json({ message: 'Welcome to Spark!' });
});
app.listen(() => {
  console.log('Server is running at http://localhost:3000');
});

// Basic API
app.get('/users/:id', (ctx) => {
  const { id } = ctx.params;
  ctx.json({ id, name: 'User ' + id });
});
app.listen(3000);

// With Middleware
app.use(middleware.logger());
app.use(middleware.cors({ origin: 'https://example.com' }));
const auth: Middleware = (ctx, next) => {
  const token = ctx.get('Authorization');
  if (!token || token !== 'Bearer valid-token') {
    return ctx.status(401).json({ error: 'Unauthorized' });
  }
  return next();
};
app.get('/protected', auth, (ctx) => {
  ctx.json({ message: 'This is a protected route.' });
});

// E-commerce API with Sessions
const api = new Router();
app.use(
  session({
    secret: 'your-secret-key',
    saveUninitialized: true,
    cookie: { maxAge: 24 * 60 * 60 * 1000, httpOnly: true, secure: false },
  })
);
api.post('/auth/login', (ctx) => {
  const { email } = ctx.body as { email: string };
  if (email && ctx.session) {
    ctx.session.userId = 1;
    ctx.json({ success: true });
  } else {
    ctx.status(401).json({ error: 'Invalid credentials' });
  }
});
api
  .get('/orders', auth, (ctx) => ctx.json({ orders: [] }))
  .post('/orders', (ctx) => ctx.status(201).end());
app.use('/api', api.routes());
app.use('/v2', api);

// Middleware factories and options
app.use(bodyParser({ limit: '5mb' }));
app.use(bodyParser.json({ limit: 1024 }));
app.use(cors({ origin: ['https://a.example', /\.b\.example$/], credentials: true }));
app.use(rateLimit({ max: 100, windowMs: 60_000, skip: (ctx) => ctx.path === '/health' }));
app.use(security());
app.use(security.csrf({ secret: 'csrf-secret' }));
app.use(serveStatic('./public', { maxAge: 3600, dotfiles: 'deny' }));
app.use(spark.static('./public'));
app.options('/x', (ctx) => ctx.status(204).end());
const port: number | string | undefined = app.options.port;

// Errors
app.get('/err', () => {
  throw createError('nope', 400, 'NOPE');
});
const notFound: Error & { status: number } = errors.notFound();

// Context helpers
const handler = async (ctx: Context<{ user?: string }>): Promise<void> => {
  ctx.state.user = 'x';
  ctx.set('X-Count', 1).setCookie('a', 'b', { sameSite: 'lax', maxAge: 1000 });
  const ip: string = ctx.ip();
  ctx.redirect('/login');
  await ctx.stream({ pipe: () => undefined, destroy: () => undefined });
  void ip;
};
void handler;
void notFound;
void port;

const settingsApp = new Spark({
  settings: { trustProxy: true, allowedRedirectDomains: ['example.com'] },
});
void settingsApp.close().then(() => undefined);
const v: string = version;
void v;
