'use strict';

/**
 * @fileoverview Router class for handling HTTP routes in Spark Framework
 * @author Spark Framework Team
 * @since 1.0.0
 * @version 1.0.0
 */

const Layer = require('./layer');
const Route = require('./route');
const { SafeRegexCache } = require('../utils/regex-validator');

const { pathToRegExp, matchPath } = Layer;

/**
 * Router class for managing HTTP routes and middleware
 *
 * The Router class provides route registration, path matching, and middleware execution.
 * It supports dynamic route parameters, nested routers, route grouping, and various
 * HTTP methods. Routes are matched using optimized regular expressions with caching.
 *
 * @class Router
 * @since 1.0.0
 *
 * @example
 * // Basic usage
 * const router = new Router();
 *
 * router.get('/users', (ctx) => {
 *   ctx.json({ users: [] });
 * });
 *
 * router.post('/users', (ctx) => {
 *   const user = ctx.body;
 *   ctx.status(201).json({ id: 123, ...user });
 * });
 *
 * @example
 * // With parameters and middleware
 * router.get('/users/:id', authenticate, (ctx) => {
 *   const userId = ctx.params.id;
 *   ctx.json({ id: userId, name: 'User' });
 * });
 *
 * @example
 * // Route grouping
 * router.group('/api/v1', (api) => {
 *   api.get('/users', getUsersHandler);
 *   api.post('/users', createUserHandler);
 * });
 */
class Router {
  /**
   * Create a new Router instance
   *
   * @param {Object} [options={}] - Router configuration options
   * @param {boolean} [options.caseSensitive=false] - Enable case-sensitive routing
   * @param {boolean} [options.strict=false] - Enable strict routing (trailing slash matters)
   *
   * @since 1.0.0
   *
   * @example
   * // Default router
   * const router = new Router();
   *
   * @example
   * // Case-sensitive router
   * const router = new Router({ caseSensitive: true });
   *
   * @example
   * // Strict routing (trailing slash matters)
   * const router = new Router({ strict: true });
   */
  constructor(options = {}) {
    /**
     * Router configuration options
     * @type {Object}
     * @private
     */
    const config = {
      ...options,
      caseSensitive: Boolean(
        options.caseSensitive !== undefined ? options.caseSensitive : options.sensitive
      ),
      strict: Boolean(options.strict),
    };
    // Also callable as router.options(path, ...handlers): a plain property
    // would hide the options() route method.
    this.options = Object.assign(
      (path, ...handlers) => Router.prototype.options.call(this, path, ...handlers),
      config
    );

    /**
     * Array of route layers (middleware and routes)
     * @type {Array}
     * @private
     */
    this.stack = [];

    /**
     * Parameter handlers for route parameters
     * @type {Object}
     * @private
     */
    this.params = {};

    /**
     * Cache for compiled regular expressions
     * @type {SafeRegexCache}
     * @private
     */
    this.regexCache = new SafeRegexCache();
  }

  /**
   * Add middleware to the router
   *
   * Middleware functions are executed for routes that match the specified path.
   * If no path is provided, middleware applies to all routes.
   *
   * @param {string|Function} pathOrMiddleware - Path pattern or middleware function
   * @param {...Function} middlewares - Additional middleware functions
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * // Global middleware
   * router.use((ctx, next) => {
   *   // Console.log removed for production
   *   return next();
   * });
   *
   * @example
   * // Path-specific middleware
   * router.use('/api', authenticateMiddleware);
   *
   * @example
   * // Multiple middleware
   * router.use('/admin', authenticate, authorize, logAccess);
   */
  use(pathOrMiddleware, ...middlewares) {
    let path = '/';
    let handlers;

    if (typeof pathOrMiddleware === 'string') {
      path = pathOrMiddleware;
      handlers = middlewares;
    } else {
      handlers = [pathOrMiddleware, ...middlewares];
    }

    for (const handler of handlers) {
      // Accept mounted routers as well as middleware functions
      const fn =
        handler && typeof handler === 'object' && typeof handler.handle === 'function'
          ? (ctx, next) => handler.handle(ctx, next)
          : handler;
      if (typeof fn !== 'function') {
        throw new TypeError('router.use() requires middleware functions or routers');
      }

      const layer = new Layer(
        path,
        {
          sensitive: this.options.caseSensitive,
          strict: this.options.strict,
          end: false,
        },
        fn,
        this
      );

      this.stack.push(layer);
    }

    return this;
  }

  /**
   * Register a GET route
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - Route handler functions
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * router.get('/', (ctx) => {
   *   ctx.json({ message: 'Hello World!' });
   * });
   *
   * @example
   * // With parameters
   * router.get('/users/:id', (ctx) => {
   *   const id = ctx.params.id;
   *   ctx.json({ id, name: 'User' });
   * });
   */
  get(path, ...handlers) {
    this.route(path, 'GET', ...handlers);
    return this;
  }

  /**
   * Register a POST route
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - Route handler functions
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * router.post('/users', (ctx) => {
   *   const user = ctx.body;
   *   ctx.status(201).json({ id: 123, ...user });
   * });
   */
  post(path, ...handlers) {
    this.route(path, 'POST', ...handlers);
    return this;
  }

  /**
   * Register a PUT route
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - Route handler functions
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * router.put('/users/:id', (ctx) => {
   *   const id = ctx.params.id;
   *   const updates = ctx.body;
   *   ctx.json({ id, ...updates });
   * });
   */
  put(path, ...handlers) {
    this.route(path, 'PUT', ...handlers);
    return this;
  }

  /**
   * Register a DELETE route
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - Route handler functions
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * router.delete('/users/:id', (ctx) => {
   *   const id = ctx.params.id;
   *   // Delete user logic
   *   ctx.status(204).end();
   * });
   */
  delete(path, ...handlers) {
    this.route(path, 'DELETE', ...handlers);
    return this;
  }

  /**
   * Register a PATCH route
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - Route handler functions
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * router.patch('/users/:id', (ctx) => {
   *   const id = ctx.params.id;
   *   const updates = ctx.body;
   *   ctx.json({ id, ...updates });
   * });
   */
  patch(path, ...handlers) {
    this.route(path, 'PATCH', ...handlers);
    return this;
  }

  /**
   * Register a HEAD route
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - Route handler functions
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * router.head('/users/:id', (ctx) => {
   *   // Check if user exists
   *   ctx.status(200).end();
   * });
   */
  head(path, ...handlers) {
    this.route(path, 'HEAD', ...handlers);
    return this;
  }

  /**
   * Register an OPTIONS route
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - Route handler functions
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * router.options('/api/*', (ctx) => {
   *   ctx.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
   *   ctx.status(200).end();
   * });
   */
  options(path, ...handlers) {
    this.route(path, 'OPTIONS', ...handlers);
    return this;
  }

  /**
   * Register a route for all HTTP methods
   *
   * @param {string} path - Route path pattern
   * @param {...Function} handlers - Route handler functions
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * router.all('/api/*', (ctx, next) => {
   *   ctx.set('X-API-Version', '1.0');
   *   return next();
   * });
   */
  all(path, ...handlers) {
    this.route(path, null, ...handlers);
    return this;
  }

  /**
   * Create a new route for the specified path and method
   *
   * This is an internal method used by the HTTP method functions (get, post, etc.).
   * It creates a new Route instance and wraps it in a Layer for the router stack.
   *
   * @param {string} path - Route path pattern
   * @param {string|null} method - HTTP method or null for all methods
   * @param {...Function} handlers - Route handler functions
   * @returns {Router} The router instance for method chaining
   *
   * @private
   * @since 1.0.0
   */
  route(path, method, ...handlers) {
    const route = new Route(path);

    if (method) {
      route[method.toLowerCase()](...handlers);
    } else {
      route.all(...handlers);
    }

    const layer = new Layer(
      path,
      {
        sensitive: this.options.caseSensitive,
        strict: this.options.strict,
        end: true,
      },
      (ctx, next) => {
        return route.dispatch(ctx, next);
      },
      this
    );

    layer.route = route;
    this.stack.push(layer);

    return route;
  }

  /**
   * Register a parameter handler
   *
   * Parameter handlers are called when a route parameter is matched.
   * They can be used for validation, transformation, or loading related data.
   *
   * @param {string} name - Parameter name
   * @param {Function} handler - Handler function (ctx, next, value, name) => {}
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * // Load user for :userId parameter
   * router.param('userId', async (ctx, next, id) => {
   *   ctx.user = await User.findById(id);
   *   if (!ctx.user) {
   *     ctx.status(404).json({ error: 'User not found' });
   *     return;
   *   }
   *   return next();
   * });
   *
   * router.get('/users/:userId', (ctx) => {
   *   ctx.json(ctx.user); // User already loaded by param handler
   * });
   */
  param(name, handler) {
    this.params[name] = handler;
    return this;
  }

  /**
   * Handle an incoming request through the router
   *
   * Processes the request through all layers (middleware and routes) in the router stack.
   * Matches paths, extracts parameters, and executes appropriate handlers.
   *
   * @param {Context} ctx - The request context
   * @param {Function} next - The next function to call if no routes match
   * @returns {Promise<void>}
   *
   * @since 1.0.0
   */
  async handle(ctx, done) {
    const originalPath = ctx.path;
    let index = 0;

    const next = async (error) => {
      // Undo prefix stripping done for a previous middleware layer
      ctx.path = originalPath;

      // Errors skip the remaining layers and propagate to the caller
      if (error) {
        return done(error);
      }

      while (index < this.stack.length) {
        const layer = this.stack[index++];

        let match;
        try {
          match = layer.match(ctx.path);
        } catch (err) {
          return done(err);
        }

        if (!match) {
          continue;
        }

        if (layer.route && !layer.route.handles_method(ctx.method)) {
          continue;
        }

        ctx.params = { ...ctx.params, ...match.params };

        try {
          if ((await this.processParams(ctx, layer, match.params)) === false) {
            return undefined;
          }

          if (!layer.route && match.path) {
            // Middleware mounted at a prefix sees the path below the prefix
            ctx.path = originalPath.slice(match.path.length) || '/';
          }

          await layer.handle(ctx, next);
        } catch (err) {
          return next(err);
        } finally {
          ctx.path = originalPath;
        }
        return undefined;
      }

      return done();
    };

    await next();
  }

  /**
   * Process route parameters through registered parameter handlers
   *
   * Calls any registered parameter handlers for the matched route parameters.
   * Parameter handlers can validate, transform, or load data based on parameter values.
   *
   * @param {Context} ctx - The request context
   * @param {Layer} layer - The matched layer
   * @param {Object} params - The extracted route parameters
   * @returns {Promise<void>}
   *
   * @private
   * @since 1.0.0
   */
  async processParams(ctx, layer, params) {
    if (!params || Object.keys(params).length === 0) {
      return;
    }

    for (const [key, value] of Object.entries(params)) {
      if (this.params[key]) {
        let continued = false;
        await this.params[key](
          ctx,
          () => {
            continued = true;
          },
          value,
          key
        );
        // A param handler that responded without calling next() ends the request
        if (!continued && ctx.responded) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Convert a path string to a regular expression
   *
   * Converts route path patterns to regular expressions for matching URLs.
   * Supports parameter patterns (:param) and wildcard patterns (*wild).
   *
   * @param {string|RegExp|Array} path - Path pattern(s) to convert
   * @param {Object} [options={}] - Conversion options
   * @param {boolean} [options.sensitive=false] - Case-sensitive matching
   * @param {boolean} [options.strict=false] - Strict mode (trailing slash matters)
   * @param {boolean} [options.end=true] - Match to end of string
   * @returns {Object} Object with regexp and keys properties
   *
   * @static
   * @since 1.0.0
   *
   * @example
   * // Simple path
   * Router.pathToRegExp('/users'); // { regexp: /^\/users\/?$/, keys: [] }
   *
   * @example
   * // With parameters
   * Router.pathToRegExp('/users/:id'); // { regexp: /^\/users\/([^/]+)\/?$/, keys: [{ name: 'id', optional: false }] }
   */
  static pathToRegExp(path, options = {}) {
    return pathToRegExp(path, options);
  }

  /**
   * Match a path against a compiled pattern
   *
   * @param {string} path - Path to match
   * @param {RegExp} regexp - Compiled pattern
   * @param {Array} keys - Parameter keys
   * @returns {false|{path: string, params: Object}} Match result
   * @throws {Error} 400 error for malformed percent-encoding in a parameter
   */
  static match(path, regexp, keys) {
    return matchPath(path, regexp, keys);
  }

  /**
   * Create a route group with a common prefix
   *
   * Groups routes under a common path prefix. The callback function receives
   * a new router instance to define routes within the group.
   *
   * @param {string} prefix - Common path prefix for the group
   * @param {Function} callback - Function that receives the group router
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * router.group('/api', (api) => {
   *   api.get('/users', getUsersHandler);
   *   api.post('/users', createUserHandler);
   *   api.get('/users/:id', getUserHandler);
   * });
   * // Creates routes: GET /api/users, POST /api/users, GET /api/users/:id
   */
  group(prefix, callback) {
    const router = new Router(this.options);
    callback(router);
    this.use(prefix, router);
    return this;
  }

  /**
   * Create a versioned API group
   *
   * Convenience method for creating API version groups with /v{version} prefix.
   *
   * @param {string|number} version - API version number
   * @param {Function} callback - Function that receives the version router
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * router.version('1', (v1) => {
   *   v1.get('/users', getUsersV1);
   *   v1.post('/users', createUserV1);
   * });
   *
   * router.version('2', (v2) => {
   *   v2.get('/users', getUsersV2);
   *   v2.post('/users', createUserV2);
   * });
   * // Creates: GET /v1/users, POST /v1/users, GET /v2/users, POST /v2/users
   */
  version(version, callback) {
    const versionPrefix = `/v${version}`;
    return this.group(versionPrefix, callback);
  }

  /**
   * Mount another router at the specified path
   *
   * Mounts a sub-router at the given path, allowing for modular route organization.
   *
   * @param {string} path - Path prefix where the router should be mounted
   * @param {Router} router - Router instance to mount
   * @returns {Router} The router instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * const userRouter = new Router();
   * userRouter.get('/', getUsersHandler);
   * userRouter.get('/:id', getUserHandler);
   *
   * const apiRouter = new Router();
   * apiRouter.mount('/users', userRouter);
   * // Creates routes: GET /users/, GET /users/:id
   */
  mount(path, router) {
    this.use(path, router);
    return this;
  }

  /**
   * Returns router middleware function
   *
   * @returns {Function} Middleware function for this router
   * @since 1.0.0
   *
   * @example
   * // Mount router on app
   * const router = new Router();
   * router.get('/users', handler);
   * app.use('/api', router.routes());
   */
  routes() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the returned middleware is a plain named function, as in 1.x
    const router = this;
    return function routerMiddleware(ctx, next) {
      return router.handle(ctx, next);
    };
  }

  /**
   * Alias for routes() method
   * @returns {Function} Middleware function
   */
  middleware(prefix) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the returned middleware is a plain named function, as in 1.x
    const router = this;
    let normalized = prefix ? (prefix.startsWith('/') ? prefix : `/${prefix}`) : '';
    while (normalized.length > 1 && normalized.endsWith('/')) {
      normalized = normalized.slice(0, -1);
    }
    if (normalized === '/') {
      normalized = '';
    }

    return async function routerMiddleware(ctx, next) {
      if (!normalized) {
        return router.handle(ctx, next);
      }
      if (ctx.path !== normalized && !ctx.path.startsWith(`${normalized}/`)) {
        return next();
      }

      const originalPath = ctx.path;
      ctx.path = originalPath.slice(normalized.length) || '/';
      try {
        await router.handle(ctx, (error) => {
          ctx.path = originalPath;
          return next(error);
        });
      } finally {
        ctx.path = originalPath;
      }
      return undefined;
    };
  }
}

/**
 * Get regular expression flags based on options
 *
 * @param {Object} options - Router options
 * @param {boolean} options.sensitive - Case sensitivity flag
 * @returns {string} Regular expression flags
 *
 * @private
 * @since 1.0.0
 */

module.exports = Router;
