// Type definitions for @oxog/spark.
// The runtime is a single CommonJS module that also serves ESM `import`.
// Node's own types are not required: request/response objects are typed
// structurally below.

/** Incoming HTTP request (structural subset of http.IncomingMessage). */
export interface IncomingMessage {
  url?: string;
  method?: string;
  httpVersion?: string;
  headers: Record<string, string | string[] | undefined>;
  [key: string]: any;
}

/** HTTP response (structural subset of http.ServerResponse). */
export interface ServerResponse {
  statusCode: number;
  headersSent: boolean;
  setHeader(name: string, value: number | string | readonly string[]): any;
  getHeader(name: string): number | string | string[] | undefined;
  end(chunk?: any): any;
  [key: string]: any;
}

/** HTTP server (structural subset of http.Server). */
export interface Server {
  listening: boolean;
  close(callback?: (error?: Error) => void): any;
  address(): { address: string; family: string; port: number } | string | null;
  [key: string]: any;
}

/** Parsed request URL (a WHATWG URL instance). */
export interface RequestURL {
  href: string;
  origin: string;
  protocol: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  searchParams: { get(name: string): string | null; getAll(name: string): string[]; has(name: string): boolean };
  toString(): string;
}

/** A readable stream that can be piped to the response. */
export interface ReadableLike {
  pipe(destination: any, options?: { end?: boolean }): any;
  destroy(error?: Error): any;
}

export interface AppSettings {
  /** Trust X-Forwarded-For / X-Real-IP in ctx.ip() and ctx.ips(). */
  trustProxy?: boolean;
  /** Hosts ctx.redirect() may send clients to (subdomains included). */
  allowedRedirectDomains?: Array<string | RegExp>;
  /** Allow redirects to any external host (not recommended). */
  allowOpenRedirects?: boolean;
  [key: string]: unknown;
}

export interface AppOptions {
  port?: number | string;
  host?: string;
  cluster?: boolean;
  https?: Record<string, unknown>;
  settings?: AppSettings;
  /** Milliseconds close() waits for in-flight requests (default 10000). */
  shutdownTimeout?: number;
  /** Close gracefully on SIGTERM/SIGINT while listening (default true). */
  handleSignals?: boolean;
  /** Exit (code 1) on uncaught exceptions while listening (default true). */
  exitOnUncaughtException?: boolean;
  /** Exit (code 1) on unhandled rejections while listening (default false). */
  exitOnUnhandledRejection?: boolean;
  [key: string]: unknown;
}

export interface CookieOptions {
  maxAge?: number;
  expires?: Date;
  path?: string;
  domain?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: 'strict' | 'lax' | 'none' | 'Strict' | 'Lax' | 'None';
}

export interface UploadedFile {
  filename: string;
  contentType: string;
  size: number;
  data: Uint8Array;
}

export interface SessionData {
  readonly id: string;
  readonly isNew: boolean;
  readonly destroyed: boolean | undefined;
  modified: boolean | undefined;
  destroy(): Promise<void>;
  regenerate(): Promise<void>;
  reload(): Promise<void>;
  save(): Promise<void>;
  touch(): Promise<void>;
  [key: string]: any;
}

export declare class Context<TState = any> {
  constructor(req: IncomingMessage, res: ServerResponse, app?: Spark);
  req: IncomingMessage;
  res: ServerResponse;
  app: Spark;
  method: string;
  url: RequestURL | null;
  originalUrl: string;
  path: string;
  mountpath?: string;
  query: Record<string, string | string[]>;
  params: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
  responseHeaders: Record<string, string | string[]>;
  cookies: Record<string, string | true>;
  /** Parsed request body (set by bodyParser). */
  body: any;
  files: Record<string, UploadedFile> | null;
  session: SessionData | null;
  state: TState;
  responded: boolean;
  statusCode: number;
  /** Set by the csrf() middleware. */
  csrfToken?: () => string;
  [key: string]: any;

  /** Read a request header (case-insensitive). */
  get(headerName: string): string | undefined;
  /** Set a response header. Rejects CR/LF/NUL in values. */
  set(headerName: string, value: string | number): this;
  setHeader(name: string, value: string | number): this;
  getHeader(name: string): string | string[] | undefined;
  removeHeader(name: string): this;
  status(code: number | string): this;
  redirect(url: string, status?: number): this;
  json(data: unknown): this;
  text(data: string): this;
  html(data: string): this;
  send(data?: unknown): this;
  end(data?: unknown): this;
  /** Pipe a readable stream as the response body (with backpressure). */
  stream(readable: ReadableLike): Promise<void>;
  setCookie(name: string, value: string | number | boolean | null | undefined, options?: CookieOptions): this;
  clearCookie(name: string, options?: CookieOptions): this;
  /** Whether the request Content-Type matches a media type, wildcard (`text/*`) or shorthand (`json`, `form`, `multipart`, `text`, `html`, `xml`). */
  is(type: string): boolean;
  /** Best of `types` for the Accept header (q-values, wildcards, shorthands), or false when none is acceptable. */
  accepts(types: string | string[]): string | false;
  fresh(): boolean;
  stale(): boolean;
  secure(): boolean;
  xhr(): boolean;
  ip(): string;
  ips(): string[];
  protocol(): 'http' | 'https';
  host(): string;
  hostname(): string;
  port(): number;
  subdomains(): string[];
  type(): string;
  charset(): string;
  length(): number;
  toJSON(): Record<string, unknown>;
}

export type Next = (error?: unknown) => Promise<void>;

/** Middleware or route handler. The return value is ignored (it may be awaited). */
export type Middleware<TState = any> = (ctx: Context<TState>, next: Next) => unknown;

export interface RouterOptions {
  caseSensitive?: boolean;
  /** Alias of caseSensitive. */
  sensitive?: boolean;
  /** Trailing slash is significant. */
  strict?: boolean;
}

/** Returned by `Router#route()`. The class is not exported at runtime, so it is exported as a type only. */
declare class Route {
  constructor(path: string);
  path: string;
  get(...handlers: Middleware[]): this;
  post(...handlers: Middleware[]): this;
  put(...handlers: Middleware[]): this;
  delete(...handlers: Middleware[]): this;
  patch(...handlers: Middleware[]): this;
  head(...handlers: Middleware[]): this;
  options(...handlers: Middleware[]): this;
  all(...handlers: Middleware[]): this;
}
export type { Route };

type RouteRegistrar<T> = (path: string | RegExp | Array<string | RegExp>, ...handlers: Middleware[]) => T;

export declare class Router {
  constructor(options?: RouterOptions);
  /** Router configuration; also callable to register OPTIONS routes. */
  options: RouterOptions & RouteRegistrar<Router>;
  use(...middleware: Array<Middleware | Router>): this;
  use(path: string, ...middleware: Array<Middleware | Router>): this;
  get: RouteRegistrar<this>;
  post: RouteRegistrar<this>;
  put: RouteRegistrar<this>;
  patch: RouteRegistrar<this>;
  delete: RouteRegistrar<this>;
  head: RouteRegistrar<this>;
  all: RouteRegistrar<this>;
  route(path: string, method: string | null, ...handlers: Middleware[]): Route;
  param(name: string, handler: (ctx: Context, next: () => void, value: string, name: string) => unknown): this;
  group(prefix: string, fn: (router: Router) => void): this;
  version(version: string | number, fn: (router: Router) => void): this;
  mount(path: string, router: Router): this;
  routes(): Middleware;
  middleware(prefix?: string): Middleware;
  handle(ctx: Context, next: Next): Promise<void>;
}

export declare class Spark {
  constructor(options?: AppOptions);
  /** Application configuration; also callable to register OPTIONS routes. */
  options: AppOptions & RouteRegistrar<Spark>;
  settings: AppSettings;
  router: Router;
  server: Server | null;
  listening: boolean;

  use(middleware: Middleware | Router): this;
  use(path: string, middleware: Middleware | Router): this;
  get: RouteRegistrar<this>;
  post: RouteRegistrar<this>;
  put: RouteRegistrar<this>;
  patch: RouteRegistrar<this>;
  delete: RouteRegistrar<this>;
  head: RouteRegistrar<this>;
  all: RouteRegistrar<this>;

  /** Start listening; the callback runs once the server is bound. */
  listen(callback?: () => void): this;
  listen(port: number | string, callback?: () => void): this;
  listen(port: number | string, host: string, callback?: () => void): this;
  /** Stop accepting connections and resolve once the server is closed. */
  close(): Promise<void>;
  handleError(error: unknown, ctx: Context): Promise<void>;
  onShutdown(handler: () => unknown): this;
  gracefulShutdown(exitCode?: number): Promise<void>;

  on(event: 'error', listener: (error: Error, ctx?: Context) => void): this;
  on(event: 'listening' | 'close', listener: () => void): this;
  on(event: string, listener: (...args: any[]) => void): this;
  once(event: string, listener: (...args: any[]) => void): this;
  off(event: string, listener: (...args: any[]) => void): this;
  emit(event: string, ...args: any[]): boolean;
}

/** @deprecated Use Spark. */
export declare const App: typeof Spark;
export declare const Application: typeof Spark;

// Middleware option types

export interface CorsOptions {
  origin?: boolean | string | Array<string | RegExp> | ((ctx: Context) => string | boolean | Promise<string | boolean>);
  credentials?: boolean;
  methods?: string[];
  allowedHeaders?: string[] | string | ((ctx: Context) => string[] | string);
  exposedHeaders?: string[];
  maxAge?: number;
  preflightContinue?: boolean;
  optionsSuccessStatus?: number;
}

export interface RateLimitStore {
  incr(key: string, windowMs: number): Promise<{ totalHits: number; resetTime: number }>;
  decrement(key: string): Promise<void>;
  reset(key: string): Promise<void>;
  cleanup?(): void;
}

export interface RateLimitOptions {
  max?: number;
  windowMs?: number;
  message?: string;
  statusCode?: number;
  /** Send X-RateLimit-* headers (default true). */
  headers?: boolean;
  keyGenerator?: (ctx: Context) => string;
  skip?: (ctx: Context) => boolean | Promise<boolean>;
  handler?: (ctx: Context, options: RateLimitOptions, resetTime?: number) => unknown;
  onLimitReached?: (ctx: Context, options: RateLimitOptions) => void;
  skipSuccessfulRequests?: boolean;
  skipFailedRequests?: boolean;
  store?: RateLimitStore;
  maxKeys?: number;
}

export interface SessionStore {
  get(id: string): Promise<Record<string, any> | null>;
  set(id: string, data: Record<string, any>, maxAge: number): Promise<void>;
  destroy(id: string): Promise<void>;
  touch(id: string, data: Record<string, any>, maxAge: number): Promise<void>;
}

export interface SessionOptions {
  secret: string;
  key?: string;
  store?: SessionStore;
  cookie?: CookieOptions;
  genid?: () => string;
  rolling?: boolean;
  resave?: boolean;
  saveUninitialized?: boolean;
}

export interface StaticOptions {
  maxAge?: number;
  index?: string | string[] | false;
  dotfiles?: 'ignore' | 'deny' | 'allow';
  /** Legacy alias for dotfiles: 'allow'. */
  hidden?: boolean;
  etag?: boolean;
  lastModified?: boolean;
  extensions?: string[];
  fallthrough?: boolean;
  redirect?: boolean;
  setHeaders?: (ctx: Context, fileName: string, stats: unknown) => void;
}

export interface CompressionOptions {
  threshold?: number;
  level?: number;
  encodings?: Array<'br' | 'gzip' | 'deflate'>;
  filter?: (ctx: Context, body: unknown) => boolean;
}

export interface BodyParserOptions {
  /** Maximum body size in bytes, or a string such as '100kb' / '5mb' (default 1mb). */
  limit?: number | string;
  type?: 'auto' | 'json' | 'urlencoded' | 'multipart' | 'text' | 'raw';
  encoding?: string;
  /** Decompress gzip/deflate/br request bodies (default true). */
  inflate?: boolean;
  verify?: (req: IncomingMessage, res: ServerResponse, body: unknown) => unknown;
}

export interface CsrfOptions {
  secret: string;
  cookieName?: string;
  cookieOptions?: CookieOptions;
  headerName?: string;
  bodyName?: string;
  sessionKey?: string;
  ignoreMethods?: string[];
}

export interface SecurityOptions {
  contentSecurityPolicy?: boolean | Record<string, string | string[] | false>;
  crossOriginEmbedderPolicy?: boolean;
  crossOriginOpenerPolicy?: boolean;
  crossOriginResourcePolicy?: boolean;
  dnsPrefetchControl?: boolean;
  frameguard?: boolean | string | { action?: string; domain?: string };
  hidePoweredBy?: boolean;
  hsts?: boolean | { maxAge?: number; includeSubDomains?: boolean; preload?: boolean };
  ieNoOpen?: boolean;
  noSniff?: boolean;
  originAgentCluster?: boolean;
  permittedCrossDomainPolicies?: boolean;
  referrerPolicy?: boolean | string;
  xssFilter?: boolean;
}

export interface CacheOptions {
  maxAge?: number;
  maxEntries?: number;
  key?: (ctx: Context) => string;
  condition?: (ctx: Context) => boolean;
  store?: { get(key: string): any; set(key: string, value: any): void };
}

// Middleware factories

export interface BodyParser {
  (options?: BodyParserOptions): Middleware;
  json(options?: BodyParserOptions): Middleware;
  urlencoded(options?: BodyParserOptions): Middleware;
  text(options?: BodyParserOptions): Middleware;
  raw(options?: BodyParserOptions): Middleware;
}

export interface Security {
  (options?: SecurityOptions): Middleware;
  csrf(options: CsrfOptions): Middleware;
  csrfToken(ctx: Context, options?: Partial<CsrfOptions>): string;
  xssProtection(options?: { escapeHtml?: boolean; escapeJson?: boolean }): Middleware;
  requestSizeLimit(options?: { limit?: number; message?: string; statusCode?: number }): Middleware;
}

export interface RateLimit {
  (options?: RateLimitOptions): Middleware & { cleanup(): void; store: RateLimitStore };
  slowDown(options?: Record<string, unknown>): Middleware;
  tokenBucket(options?: Record<string, unknown>): Middleware;
  MemoryStore: new (options?: { maxKeys?: number }) => RateLimitStore;
}

export interface SessionFactory {
  (options: SessionOptions): Middleware;
  MemoryStore: new () => SessionStore;
  FileStore: new (options?: { path?: string; ttl?: number }) => SessionStore;
}

export interface StaticFactory {
  (root: string, options?: StaticOptions): Middleware;
  serveStatic(root: string, options?: StaticOptions): Middleware;
}

export interface CompressionFactory {
  (options?: CompressionOptions): Middleware;
  gzip(options?: CompressionOptions): Middleware;
  deflate(options?: CompressionOptions): Middleware;
  brotli(options?: CompressionOptions): Middleware;
}

export declare const bodyParser: BodyParser;
export declare const cors: (options?: CorsOptions) => Middleware;
export declare const compression: CompressionFactory;
export declare const rateLimit: RateLimit;
export declare const session: SessionFactory;
export declare const security: Security;
export declare const csrf: Security['csrf'];
export declare const csrfToken: Security['csrfToken'];
export declare const serveStatic: StaticFactory;
export declare const healthCheck: (options?: Record<string, unknown>) => Middleware;
export declare const metrics: (options?: Record<string, unknown>) => Middleware;
export declare const logger: (options?: Record<string, unknown>) => Middleware;
export declare const cache: (options?: CacheOptions) => Middleware;
declare const staticMiddleware: StaticFactory;
export { staticMiddleware as static };

// Error handling

export interface HttpError extends Error {
  status: number;
  code?: string;
}

export declare function asyncHandler(fn: Middleware): Middleware;
export declare function createError(message: string, status?: number, code?: string | null): HttpError;
export declare const errors: {
  badRequest(message?: string): HttpError;
  unauthorized(message?: string): HttpError;
  forbidden(message?: string): HttpError;
  notFound(message?: string): HttpError;
  methodNotAllowed(message?: string): HttpError;
  conflict(message?: string): HttpError;
  gone(message?: string): HttpError;
  unprocessableEntity(message?: string): HttpError;
  tooManyRequests(message?: string): HttpError;
  internalServerError(message?: string): HttpError;
  notImplemented(message?: string): HttpError;
  badGateway(message?: string): HttpError;
  serviceUnavailable(message?: string): HttpError;
  gatewayTimeout(message?: string): HttpError;
};

export declare const errorHandling: {
  asyncHandler: typeof asyncHandler;
  errorHandler: (...args: any[]) => unknown;
  createError: typeof createError;
  errors: typeof errors;
};

export declare const middleware: {
  bodyParser: BodyParser;
  cors: typeof cors;
  compression: CompressionFactory;
  compress: CompressionFactory;
  static: StaticFactory;
  session: SessionFactory;
  rateLimit: RateLimit;
  security: Security;
  helmet: Security;
  healthCheck: typeof healthCheck;
  health: typeof healthCheck;
  metrics: typeof metrics;
  logger: typeof logger;
  cache: typeof cache;
};

export declare const utils: {
  ContextPool: new (maxSize?: number) => {
    acquire(req: IncomingMessage, res: ServerResponse, app: Spark): Context;
    release(ctx: Context): void;
  };
  RegexValidator: any;
  SafeRegexCache: any;
};

/** Package version. */
export declare const version: string;

declare const spark: {
  Spark: typeof Spark;
  App: typeof Spark;
  Application: typeof Spark;
  Router: typeof Router;
  Context: typeof Context;
  middleware: typeof middleware;
  bodyParser: BodyParser;
  cors: typeof cors;
  compression: CompressionFactory;
  static: StaticFactory;
  serveStatic: StaticFactory;
  session: SessionFactory;
  rateLimit: RateLimit;
  security: Security;
  csrf: typeof csrf;
  csrfToken: typeof csrfToken;
  healthCheck: typeof healthCheck;
  metrics: typeof metrics;
  logger: typeof logger;
  cache: typeof cache;
  errorHandling: typeof errorHandling;
  asyncHandler: typeof asyncHandler;
  createError: typeof createError;
  errors: typeof errors;
  utils: typeof utils;
  version: string;
};
export default spark;
