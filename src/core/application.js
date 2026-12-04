'use strict';

/**
 * @fileoverview Core Application class for the Spark Web Framework
 * @author Spark Framework Team
 * @since 1.0.0
 * @version 1.0.0
 */

const http = require('http');
const https = require('https');
const cluster = require('cluster');
const os = require('os');
const EventEmitter = require('events');

const Context = require('./context');
const Router = require('../router/router');
const { createMiddleware } = require('./middleware');
const { definedOptions } = require('../utils/defined-options');

/**
 * Core Application class that extends EventEmitter to provide a web server framework
 *
 * The Application class is the foundation of the Spark framework, providing HTTP/HTTPS server
 * capabilities, middleware support, routing, error handling, and graceful shutdown mechanisms.
 * It supports both single-process and cluster modes for high-performance applications.
 *
 * @class Application
 * @extends EventEmitter
 * @since 1.0.0
 *
 * @fires Application#error - Emitted when an application error occurs
 * @fires Application#listening - Emitted when the server starts listening
 * @fires Application#close - Emitted when the server closes
 * @fires Application#uncaughtException - Emitted when an uncaught exception occurs
 * @fires Application#unhandledRejection - Emitted when an unhandled promise rejection occurs
 *
 * @example
 * // Basic HTTP server
 * const app = new Application({ port: 3000 });
 *
 * app.use((ctx, next) => {
 *   // Console.log removed for production
 *   return next();
 * });
 *
 * app.get('/', (ctx) => {
 *   ctx.json({ message: 'Hello World!' });
 * });
 *
 * app.listen();
 *
 * @example
 * // HTTPS server with security options
 * const fs = require('fs');
 * const app = new Application({
 *   port: 443,
 *   https: {
 *     key: fs.readFileSync('private-key.pem'),
 *     cert: fs.readFileSync('certificate.pem')
 *   }
 * });
 *
 * app.listen();
 *
 * @example
 * // Cluster mode for multi-core systems
 * const app = new Application({
 *   port: 8080,
 *   cluster: true
 * });
 *
 * app.listen();
 */
class Application extends EventEmitter {
  /**
   * Create a new Application instance
   *
   * @param {Object} [options={}] - Configuration options for the application
   * @param {number} [options.port=3000] - Port number to listen on (also reads from PORT env var)
   * @param {string} [options.host='127.0.0.1'] - Host address to bind to (also reads from HOST env var)
   * @param {boolean} [options.cluster=false] - Enable cluster mode for multi-core systems
   * @param {Object} [options.https] - HTTPS configuration with key and cert properties
   * @param {Object} [options.settings] - Context settings: `trustProxy`, `allowedRedirectDomains`, `allowOpenRedirects`
   * @param {number} [options.shutdownTimeout=10000] - Milliseconds close() waits for in-flight requests
   * @param {boolean} [options.handleSignals=true] - Close gracefully on SIGTERM/SIGINT while listening
   * @param {boolean} [options.exitOnUncaughtException=true] - Exit process (code 1) on uncaught exceptions while listening
   * @param {boolean} [options.exitOnUnhandledRejection=false] - Exit process (code 1) on unhandled rejections while listening
   *
   * Security middleware (CORS, CSRF, rate limiting, security headers) is not
   * enabled by constructor options; register it with app.use().
   *
   * @since 1.0.0
   *
   * @example
   * // Basic configuration
   * const app = new Application({
   *   port: 8080,
   *   host: '0.0.0.0'
   * });
   *
   * @example
   * // With security middleware
   * const { Spark, cors, rateLimit, security } = require('@oxog/spark');
   * const app = new Spark({ settings: { trustProxy: true } });
   * app.use(security());
   * app.use(cors({ origin: ['https://example.com'] }));
   * app.use(rateLimit({ max: 200, windowMs: 60000 }));
   */
  constructor(options = {}) {
    super();

    // Set max event listeners to prevent warning
    this.setMaxListeners(50);

    const config = {
      port: process.env.PORT || 3000,
      host: process.env.HOST || '127.0.0.1', // Secure default: localhost only
      cluster: false,
      // Milliseconds close() waits for in-flight requests before it destroys
      // the remaining sockets.
      shutdownTimeout: 10000,
      ...definedOptions(options),
    };

    /**
     * Application configuration. It is also callable as `app.options(path,
     * ...handlers)` to register OPTIONS routes; a plain property would hide the
     * options() route method.
     * @type {Object & Function}
     */
    this.options = Object.assign(
      (path, ...handlers) => Application.prototype.options.call(this, path, ...handlers),
      config
    );

    /**
     * Application settings read by the request context
     * (`trustProxy`, `allowedRedirectDomains`, `allowOpenRedirects`).
     * @type {Object}
     */
    this.settings = { ...(options.settings || {}) };

    /**
     * Array of middleware functions
     * @type {Function[]}
     * @private
     */
    this.middlewares = [];

    /**
     * Router instance for handling routes
     * @type {Router}
     * @private
     */
    this.router = new Router();

    /**
     * HTTP/HTTPS server instance
     * @type {http.Server|https.Server|null}
     * @private
     */
    this.server = null;

    /**
     * Whether the server is currently listening
     * @type {boolean}
     * @private
     */
    this.listening = false;

    /**
     * Array of cleanup handler functions
     * @type {Function[]}
     * @private
     */
    this.cleanupHandlers = [];

    /**
     * Middleware factory instance
     * @type {Object}
     * @private
     */
    this.middleware = createMiddleware(this);

    this.on('error', (error) => {
      console.error('Application error:', error);
    });

    /**
     * Process-level listeners installed while the server is listening
     * @type {Map<string, Function>}
     * @private
     */
    this._processHandlers = new Map();
  }

  /**
   * Install process-level handlers (uncaught errors and termination signals).
   *
   * They are installed when the server starts listening and removed by
   * close(), so constructing applications (for example in tests) does not
   * leak process listeners or change how the process reacts to errors.
   *
   * @private
   */
  installProcessHandlers() {
    if (this._processHandlers.size > 0) {
      return;
    }

    const onUncaughtException = (error) => {
      console.error('Uncaught Exception:', error);
      this.emit('uncaughtException', error);

      if (this.options.exitOnUncaughtException !== false) {
        console.error('Shutting down due to uncaught exception...');
        this.gracefulShutdown(1);
      } else {
        console.error('Continuing after uncaught exception (not recommended for production)');
      }
    };

    const onUnhandledRejection = (reason, promise) => {
      console.error('Unhandled Rejection at:', promise, 'reason:', reason);
      this.emit('unhandledRejection', reason, promise);

      if (this.options.exitOnUnhandledRejection === true) {
        console.error('Shutting down due to unhandled rejection...');
        this.gracefulShutdown(1);
      }
    };

    this._processHandlers.set('uncaughtException', onUncaughtException);
    this._processHandlers.set('unhandledRejection', onUnhandledRejection);

    if (this.options.handleSignals !== false) {
      const onSignal = () => this.gracefulShutdown(0);
      this._processHandlers.set('SIGTERM', onSignal);
      this._processHandlers.set('SIGINT', onSignal);
      if (process.platform === 'win32') {
        this._processHandlers.set('SIGBREAK', onSignal);
      }
    }

    for (const [event, handler] of this._processHandlers) {
      process.on(event, handler);
    }
  }

  /**
   * Remove the process-level handlers installed by installProcessHandlers().
   *
   * @private
   */
  removeProcessHandlers() {
    for (const [event, handler] of this._processHandlers) {
      process.removeListener(event, handler);
    }
    this._processHandlers.clear();
  }

  /**
   * Add middleware to the application
   *
   * Middleware functions are executed in the order they are added. Each middleware
   * function receives the context object and a next function to continue to the next middleware.
   *
   * @param {string|Function|Router} pathOrMiddleware - Path prefix, middleware function, or router instance
   * @param {Function} [middleware] - Middleware function when first parameter is a path
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * // Global middleware
   * app.use((ctx, next) => {
   *   // Console.log removed for production
   *   return next();
   * });
   *
   * @example
   * // Path-specific middleware
   * app.use('/api', (ctx, next) => {
   *   ctx.set('X-API-Version', '1.0');
   *   return next();
   * });
   *
   * @example
   * // Router middleware
   * const router = new Router();
   * router.get('/users', (ctx) => ctx.json({ users: [] }));
   * app.use('/api', router);
   */
  use(pathOrMiddleware, middleware) {
    if (typeof pathOrMiddleware === 'function') {
      this.middlewares.push(pathOrMiddleware);

      // Register cleanup handler if middleware has one
      if (pathOrMiddleware.cleanup) {
        this.cleanupHandlers.push(pathOrMiddleware.cleanup);
      }
    } else if (
      typeof pathOrMiddleware === 'string' &&
      (typeof middleware === 'function' ||
        (middleware && typeof middleware === 'object' && typeof middleware.handle === 'function'))
    ) {
      const prefix = normalizePrefix(pathOrMiddleware);
      const handler =
        typeof middleware === 'function' ? middleware : (ctx, next) => middleware.handle(ctx, next);

      this.middlewares.push(async (ctx, next) => {
        const remainder = stripPrefix(ctx.path, prefix);
        if (remainder === null) {
          return next();
        }

        const originalPath = ctx.path;
        const hadMountpath = Object.prototype.hasOwnProperty.call(ctx, 'mountpath');
        const originalMountpath = ctx.mountpath;
        ctx.path = remainder;
        ctx.mountpath = prefix;

        const restore = () => {
          ctx.path = originalPath;
          if (hadMountpath) {
            ctx.mountpath = originalMountpath;
          } else {
            delete ctx.mountpath;
          }
        };

        try {
          // Middleware after the mount point sees the full path again.
          await handler(ctx, (error) => {
            restore();
            return next(error);
          });
        } finally {
          restore();
        }
      });

      if (typeof middleware === 'function' && middleware.cleanup) {
        this.cleanupHandlers.push(middleware.cleanup);
      }
    } else if (
      pathOrMiddleware &&
      typeof pathOrMiddleware === 'object' &&
      typeof pathOrMiddleware.handle === 'function'
    ) {
      // This is a router being mounted without path prefix
      const router = pathOrMiddleware;
      this.middlewares.push((ctx, next) => router.handle(ctx, next));
    } else {
      throw new TypeError('app.use() requires a middleware function or a router');
    }
    return this;
  }

  /**
   * Register a GET route handler
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - One or more handler functions
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * app.get('/', (ctx) => {
   *   ctx.json({ message: 'Hello World!' });
   * });
   *
   * @example
   * // With middleware
   * app.get('/protected', authenticate, (ctx) => {
   *   ctx.json({ user: ctx.user });
   * });
   */
  get(path, ...handlers) {
    this.router.get(path, ...handlers);
    return this;
  }

  /**
   * Register a POST route handler
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - One or more handler functions
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * app.post('/users', (ctx) => {
   *   const userData = ctx.body;
   *   ctx.json({ id: 123, ...userData });
   * });
   */
  post(path, ...handlers) {
    this.router.post(path, ...handlers);
    return this;
  }

  /**
   * Register a PUT route handler
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - One or more handler functions
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * app.put('/users/:id', (ctx) => {
   *   const id = ctx.params.id;
   *   const userData = ctx.body;
   *   ctx.json({ id, ...userData });
   * });
   */
  put(path, ...handlers) {
    this.router.put(path, ...handlers);
    return this;
  }

  /**
   * Register a DELETE route handler
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - One or more handler functions
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * app.delete('/users/:id', (ctx) => {
   *   const id = ctx.params.id;
   *   // Delete user logic here
   *   ctx.status(204).end();
   * });
   */
  delete(path, ...handlers) {
    this.router.delete(path, ...handlers);
    return this;
  }

  /**
   * Register a PATCH route handler
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - One or more handler functions
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * app.patch('/users/:id', (ctx) => {
   *   const id = ctx.params.id;
   *   const updates = ctx.body;
   *   ctx.json({ id, ...updates });
   * });
   */
  patch(path, ...handlers) {
    this.router.patch(path, ...handlers);
    return this;
  }

  /**
   * Register a HEAD route handler
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - One or more handler functions
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * app.head('/users/:id', (ctx) => {
   *   // Check if user exists
   *   ctx.status(200).end();
   * });
   */
  head(path, ...handlers) {
    this.router.head(path, ...handlers);
    return this;
  }

  /**
   * Register an OPTIONS route handler
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - One or more handler functions
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * app.options('/api/*', (ctx) => {
   *   ctx.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
   *   ctx.status(200).end();
   * });
   */
  options(path, ...handlers) {
    this.router.options(path, ...handlers);
    return this;
  }

  /**
   * Register a route handler for all HTTP methods
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - One or more handler functions
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * app.all('/api/*', (ctx, next) => {
   *   ctx.set('X-API-Version', '1.0');
   *   return next();
   * });
   */
  all(path, ...handlers) {
    this.router.all(path, ...handlers);
    return this;
  }

  /**
   * Handle an incoming HTTP request
   *
   * Creates a new context object and executes the middleware chain.
   * Catches and handles any errors that occur during request processing.
   *
   * @param {http.IncomingMessage} req - The HTTP request object
   * @param {http.ServerResponse} res - The HTTP response object
   * @returns {Promise<void>}
   *
   * @private
   * @since 1.0.0
   */
  async handleRequest(req, res) {
    let ctx;
    try {
      ctx = new Context(req, res, this);
    } catch (error) {
      // The request line or Host header could not be parsed into a URL.
      if (!res.headersSent) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Connection', 'close');
      }
      res.end(JSON.stringify({ status: 400, error: 'Bad Request' }));
      return;
    }

    try {
      await this.executeMiddleware(ctx);
    } catch (error) {
      await this.handleError(error, ctx);
    }
  }

  /**
   * Execute the middleware chain for a request
   *
   * Runs all registered middleware functions in order, followed by the router.
   * If no middleware handles the request, returns a 404 Not Found response.
   *
   * @param {Context} ctx - The request context object
   * @returns {Promise<void>}
   *
   * @private
   * @since 1.0.0
   */
  async executeMiddleware(ctx) {
    const middlewares = [...this.middlewares];

    middlewares.push((ctx, next) => {
      return this.router.handle(ctx, next);
    });

    let index = 0;

    const next = async (error) => {
      // An error passed to next() skips the remaining middleware
      if (error) {
        await this.handleError(error, ctx);
        return;
      }

      if (index >= middlewares.length) {
        if (!ctx.responded) {
          ctx.status(404).json({ error: 'Not Found' });
        }
        return;
      }

      const middleware = middlewares[index++];
      await middleware(ctx, next);
    };

    await next();
  }

  /**
   * Handle errors that occur during request processing
   *
   * Emits an 'error' event and sends an appropriate error response to the client.
   * In development mode, includes the error message in the response.
   *
   * @param {Error} error - The error that occurred
   * @param {Context} ctx - The request context object
   * @returns {Promise<void>}
   *
   * @private
   * @since 1.0.0
   */
  async handleError(error, ctx) {
    // Only emit error event if not in test mode
    if (!process.env.TEST_MODE) {
      // Each listener is called on its own: a failing one must not stop the
      // others or keep the client from getting its error response.
      const listeners = this.rawListeners('error');
      if (listeners.length === 0) {
        console.error('[@oxog/spark] Unhandled application error:', error);
      }
      for (const listener of listeners) {
        try {
          listener.call(this, error, ctx);
        } catch (listenerError) {
          console.error("[@oxog/spark] 'error' listener failed:", listenerError);
        }
      }
    }

    if (!ctx.responded) {
      try {
        error = error || {};
        // Use the error's status when it is a valid 4xx/5xx code, else 500
        const rawStatus = Number(error.status || error.statusCode);
        const statusCode =
          Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;

        // SECURITY: Sanitize error messages to prevent information disclosure
        const isDevelopment = process.env.NODE_ENV === 'development';

        // Prepare error response
        const errorResponse = {
          status: statusCode,
        };

        // SECURITY: Only expose error message for client errors (4xx) or in development
        if (statusCode < 500 || isDevelopment) {
          errorResponse.error = error.message || 'Internal Server Error';
        } else {
          // In production, use generic message for server errors to prevent info leakage
          errorResponse.error = 'Internal Server Error';
        }

        // SECURITY: Only add error code if it's safe to expose
        if (error.code && (statusCode < 500 || isDevelopment)) {
          errorResponse.code = error.code;
        }

        // SECURITY: Never expose error.details in production for 5xx errors
        if (error.details && (statusCode < 500 || isDevelopment)) {
          errorResponse.details = error.details;
        }

        // SECURITY: Only add stack trace in development mode with explicit flag
        if (isDevelopment && process.env.EXPOSE_STACK_TRACES !== 'false') {
          errorResponse.stack = error.stack;
        }

        ctx.status(statusCode).json(errorResponse);
      } catch (responseError) {
        console.error('Error sending error response:', responseError);
        if (!ctx.res.headersSent) {
          ctx.res.statusCode = 500;
        }
        if (!ctx.res.writableEnded) {
          ctx.res.end();
        }
      }
    } else if (ctx.res && !ctx.res.writableEnded && ctx.res.headersSent) {
      // A streamed response failed mid-way: the status is already sent, so
      // abort the connection instead of leaving the client waiting.
      ctx.res.destroy(error instanceof Error ? error : undefined);
    }
  }

  /**
   * Create an HTTP or HTTPS server instance
   *
   * Creates either an HTTP or HTTPS server based on the configuration.
   * Sets up error handling for server and client errors.
   *
   * @returns {http.Server|https.Server} The created server instance
   *
   * @private
   * @since 1.0.0
   */
  createServer() {
    const onRequest = (req, res) => {
      if (this._closing) {
        // Do not keep connections alive while the server is shutting down.
        res.setHeader('Connection', 'close');
      }
      res.once('finish', () => {
        if (this._closing) {
          this.closeIdleConnections();
        }
      });
      this.handleRequest(req, res).catch((error) => {
        console.error('Unhandled error while handling a request:', error);
        if (!res.writableEnded) {
          res.destroy();
        }
      });
    };

    this.server = this.options.https
      ? https.createServer(this.options.https, onRequest)
      : http.createServer(onRequest);

    this._sockets = new Set();
    this.server.on('connection', (socket) => {
      this._sockets.add(socket);
      socket.once('close', () => this._sockets.delete(socket));
    });

    this.server.on('error', (error) => {
      this.emit('error', error);
    });

    this.server.on('clientError', (error, socket) => {
      if (error.code === 'ECONNRESET' || !socket.writable) {
        return;
      }
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    });

    return this.server;
  }

  /**
   * Start listening for incoming requests
   *
   * Starts the server in either cluster mode (if configured) or single-process mode.
   * Supports various parameter combinations for flexibility.
   *
   * @param {number|Function} [port] - Port number or callback function
   * @param {string|Function} [host] - Host address or callback function
   * @param {Function} [callback] - Callback function called when server starts listening
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * // Use default port and host
   * app.listen();
   *
   * @example
   * // Specify port
   * app.listen(8080);
   *
   * @example
   * // Specify port and host
   * app.listen(8080, '0.0.0.0');
   *
   * @example
   * // With callback
   * app.listen(3000, () => {
   *   // Console.log removed for production
   * });
   */
  listen(port, host, callback) {
    if (typeof port === 'function') {
      callback = port;
      port = this.options.port;
      host = this.options.host;
    } else if (typeof host === 'function') {
      callback = host;
      host = this.options.host;
    }

    port = port !== undefined ? port : this.options.port;
    host = host || this.options.host;

    // Use isPrimary (Node.js v16+) with fallback to isMaster for older versions
    const isPrimary = cluster.isPrimary !== undefined ? cluster.isPrimary : cluster.isMaster;

    if (this.options.cluster && isPrimary) {
      return this.startCluster(port, host, callback);
    }

    return this.startServer(port, host, callback);
  }

  /**
   * Start the application in cluster mode
   *
   * Creates worker processes equal to the number of CPU cores.
   * Automatically restarts workers if they die.
   *
   * @param {number} port - Port number to listen on
   * @param {string} host - Host address to bind to
   * @param {Function} [callback] - Callback function called when cluster starts
   * @returns {Application} The application instance for method chaining
   *
   * @private
   * @since 1.0.0
   */
  startCluster(port, host, callback) {
    const numCPUs = os.cpus().length;

    // Console.log removed for production

    for (let i = 0; i < numCPUs; i++) {
      cluster.fork();
    }

    // Removed by close(), so workers are not restarted after the app is closed.
    if (!this._clusterExitHandler) {
      this._clusterExitHandler = (_worker, _code, _signal) => {
        // Console.log removed for production
        cluster.fork();
      };
      cluster.on('exit', this._clusterExitHandler);
    }

    if (callback) {
      callback();
    }

    return this;
  }

  /**
   * Start the server in single-process mode
   *
   * Creates the server and starts listening on the specified port and host.
   * Emits a 'listening' event when the server is ready.
   *
   * @param {number} port - Port number to listen on
   * @param {string} host - Host address to bind to
   * @param {Function} [callback] - Callback function called when server starts listening
   * @returns {Application} The application instance for method chaining
   *
   * @throws {Error} Throws an error if the server is already listening
   *
   * @private
   * @since 1.0.0
   */
  startServer(port, host, callback) {
    if (this.listening || (this.server && this.server.listening)) {
      throw new Error('Server is already listening');
    }

    this._closing = false;
    this._cleanedUp = false;
    this.createServer();
    this.installProcessHandlers();

    this.server.listen(port, host, () => {
      this.listening = true;

      if (callback) {
        callback();
      }

      this.emit('listening');
    });

    return this;
  }

  /**
   * Close idle keep-alive connections (no request in flight).
   *
   * @private
   */
  closeIdleConnections() {
    if (!this.server) {
      return;
    }
    if (typeof this.server.closeIdleConnections === 'function') {
      this.server.closeIdleConnections();
    }
  }

  /**
   * Destroy every open connection, including ones with requests in flight.
   *
   * @private
   */
  destroyConnections() {
    if (this.server && typeof this.server.closeAllConnections === 'function') {
      this.server.closeAllConnections();
    }
    for (const socket of this._sockets || []) {
      socket.destroy();
    }
  }

  /**
   * Stop accepting connections and close the server.
   *
   * Closes idle keep-alive connections immediately, lets in-flight requests
   * finish, destroys connections that are still open after
   * `options.shutdownTimeout` milliseconds (default 10s), and then runs the
   * registered cleanup handlers (middleware `cleanup` and `onShutdown`), so
   * requests still being answered can use the resources they release. Cleanup
   * runs once per listen()/close() cycle; concurrent calls share one close.
   * Process-level handlers installed by listen() are removed. The returned
   * promise resolves once the server is closed; no timers are left behind.
   *
   * @returns {Promise<void>} Promise that resolves when the server is closed
   *
   * @since 1.0.0
   *
   * @example
   * await app.close();
   */
  close() {
    this.removeProcessHandlers();
    if (this._clusterExitHandler) {
      cluster.removeListener('exit', this._clusterExitHandler);
      this._clusterExitHandler = null;
    }

    if (!this.server) {
      return Promise.resolve();
    }
    if (!this._closePromise) {
      this._closePromise = this.closeServer().finally(() => {
        this._closePromise = null;
      });
    }
    return this._closePromise;
  }

  /**
   * close() for a started server: stop it, then run the cleanup handlers.
   *
   * @private
   */
  async closeServer() {
    const server = this.server;
    this._closing = true;

    try {
      await this.stopServer(server);
    } finally {
      if (!this._cleanedUp) {
        this._cleanedUp = true;
        await this.runCleanupHandlers();
      }
    }
  }

  /**
   * Stop accepting connections and wait until open connections are gone.
   *
   * @param {http.Server|https.Server} server - Server to stop
   * @returns {Promise<void>}
   * @private
   */
  async stopServer(server) {
    if (!server.listening) {
      this.listening = false;
      return;
    }

    await new Promise((resolve, reject) => {
      const timeout = Number(this.options.shutdownTimeout);
      const forceTimer = setTimeout(
        () => {
          this.destroyConnections();
        },
        Number.isFinite(timeout) && timeout >= 0 ? timeout : 10000
      );
      if (forceTimer.unref) {
        forceTimer.unref();
      }

      server.close((error) => {
        clearTimeout(forceTimer);
        this.listening = false;

        if (error) {
          reject(error);
        } else {
          this.emit('close');
          resolve();
        }
      });

      this.closeIdleConnections();
    });
  }

  /**
   * Run all registered cleanup handlers
   *
   * Executes cleanup functions registered by middleware in the order they were added.
   * Errors in cleanup handlers are logged but do not prevent other handlers from running.
   * The handlers stay registered, so the next listen()/close() cycle runs them again.
   *
   * @returns {Promise<void>}
   *
   * @private
   * @since 1.0.0
   */
  async runCleanupHandlers() {
    // Console.log removed for production

    for (const handler of this.cleanupHandlers) {
      try {
        await handler();
      } catch (error) {
        console.error('Error in cleanup handler:', error);
      }
    }
  }

  /**
   * Perform a graceful shutdown of the application
   *
   * Stops accepting new connections, waits for existing requests to complete,
   * runs cleanup handlers, and exits the process. Prevents multiple shutdown attempts.
   *
   * @param {number} [exitCode=0] - Process exit code (1 after an uncaught exception)
   * @returns {Promise<void>}
   *
   * @since 1.0.0
   *
   * @example
   * // Trigger graceful shutdown
   * process.on('SIGTERM', () => {
   *   app.gracefulShutdown();
   * });
   */
  async gracefulShutdown(exitCode = 0) {
    // Prevent multiple shutdown attempts
    if (this.shuttingDown) {
      return;
    }
    this.shuttingDown = true;

    try {
      await this.close();
      process.exit(exitCode);
    } catch (error) {
      console.error('Error during shutdown:', error);
      process.exit(1);
    }
  }

  /**
   * Register a cleanup handler for application shutdown
   *
   * Cleanup handlers are called during graceful shutdown to clean up resources
   * like database connections, file handles, or external service connections.
   *
   * @param {Function} handler - Async function to call during shutdown
   * @returns {Application} The application instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * // Register database cleanup
   * app.onShutdown(async () => {
   *   await database.close();
   *   // Console.log removed for production
   * });
   *
   * @example
   * // Register multiple cleanup handlers
   * app.onShutdown(() => cache.disconnect())
   *    .onShutdown(() => logger.flush());
   */
  onShutdown(handler) {
    if (typeof handler === 'function') {
      this.cleanupHandlers.push(handler);
    }
    return this;
  }
}

/**
 * Normalize a mount prefix: leading slash, no trailing slash ('' for root).
 *
 * @param {string} prefix - Mount path
 * @returns {string} Normalized prefix
 * @private
 */
function normalizePrefix(prefix) {
  let normalized = prefix.startsWith('/') ? prefix : `/${prefix}`;
  while (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized === '/' ? '' : normalized;
}

/**
 * Strip a mount prefix from a path, matching whole path segments only
 * ('/api' matches '/api' and '/api/users', not '/apiary').
 *
 * @param {string} path - Request path
 * @param {string} prefix - Normalized prefix
 * @returns {string|null} Remaining path, or null when the prefix does not match
 * @private
 */
function stripPrefix(path, prefix) {
  if (prefix === '') {
    return path;
  }
  if (path === prefix) {
    return '/';
  }
  if (path.length > prefix.length && path[prefix.length] === '/' && path.startsWith(prefix)) {
    return path.slice(prefix.length);
  }
  return null;
}

module.exports = Application;
