'use strict';

/**
 * @fileoverview CORS middleware for Spark Framework
 * @since 1.0.0
 */

const DEFAULT_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH'];

/**
 * Create a CORS middleware.
 *
 * `origin` may be `false` (default: CORS disabled), `'*'`, `true` (reflect any
 * origin; public APIs only), a fixed origin string, an array of allowed
 * origins (strings or RegExps), or a function `(ctx) => string | boolean`.
 * Responses whose `Access-Control-Allow-Origin` depends on the request carry
 * `Vary: Origin` so shared caches do not serve them to other origins.
 * `'*'` or `true` combined with `credentials: true` is rejected when the
 * middleware is created.
 *
 * Only real preflight requests (OPTIONS with `Origin` and
 * `Access-Control-Request-Method`) are answered by the middleware; other
 * OPTIONS requests continue to the application.
 *
 * @param {Object} [options={}] - CORS options
 * @returns {Function} Middleware
 */
function cors(options = {}) {
  const opts = {
    ...options,
    origin: options.origin !== undefined ? options.origin : false, // Secure default: CORS disabled
    methods: options.methods || DEFAULT_METHODS,
    allowedHeaders: options.allowedHeaders || ['Content-Type', 'Authorization'],
    exposedHeaders: options.exposedHeaders || [],
    credentials: options.credentials || false,
    maxAge: options.maxAge ?? 86400,
    preflightContinue: options.preflightContinue || false,
    optionsSuccessStatus: options.optionsSuccessStatus || 204,
  };

  if (opts.credentials && (opts.origin === '*' || opts.origin === true)) {
    throw new Error(
      `CORS origin ${opts.origin === '*' ? '"*"' : 'true (reflect all)'} cannot be used with credentials enabled. ` +
        'Use a whitelist instead.'
    );
  }

  if (opts.origin === true) {
    console.warn(
      '[SECURITY WARNING] CORS origin: true reflects all origins. ' +
        'This should only be used for public APIs. Use a whitelist array or function for better security.'
    );
  }

  const dynamicOrigin =
    opts.origin !== false && opts.origin !== '*' && typeof opts.origin !== 'string';

  return async (ctx, next) => {
    if (dynamicOrigin) {
      appendVary(ctx, 'Origin');
    }

    const origin = await getOrigin(ctx, opts);
    if (origin) {
      ctx.set('Access-Control-Allow-Origin', origin);

      if (opts.credentials) {
        ctx.set('Access-Control-Allow-Credentials', 'true');
      }

      if (opts.exposedHeaders && opts.exposedHeaders.length > 0) {
        ctx.set('Access-Control-Expose-Headers', opts.exposedHeaders.join(', '));
      }
    }

    const isPreflight =
      ctx.method === 'OPTIONS' &&
      ctx.get('origin') !== undefined &&
      ctx.get('access-control-request-method') !== undefined;

    if (isPreflight) {
      handlePreflight(ctx, opts);
      if (!opts.preflightContinue) {
        return undefined;
      }
    }

    return next();
  };
}

/**
 * Resolve the Access-Control-Allow-Origin value for a request.
 *
 * @param {Context} ctx - Request context
 * @param {Object} opts - CORS options
 * @returns {Promise<string|null>} Origin to allow, or null
 * @private
 */
async function getOrigin(ctx, opts) {
  const origin = opts.origin;
  const requestOrigin = ctx.get('origin');

  if (origin === false) {
    return null; // CORS disabled
  }

  if (origin === '*') {
    return '*';
  }

  if (origin === true) {
    return requestOrigin || '*';
  }

  if (typeof origin === 'string') {
    return origin;
  }

  if (typeof origin === 'function') {
    const result = await origin(ctx);
    if (result === true) {
      return requestOrigin || null;
    }
    return typeof result === 'string' && result ? result : null;
  }

  if (Array.isArray(origin) && requestOrigin) {
    const allowed = origin.some((entry) =>
      entry instanceof RegExp ? entry.test(requestOrigin) : entry === requestOrigin
    );
    return allowed ? requestOrigin : null;
  }

  return null;
}

/**
 * Add a token to the Vary response header.
 *
 * @param {Context} ctx - Request context
 * @param {string} field - Header name
 * @private
 */
function appendVary(ctx, field) {
  const current = ctx.getHeader('vary');
  if (!current) {
    ctx.set('Vary', field);
    return;
  }
  const fields = String(current)
    .split(',')
    .map((f) => f.trim().toLowerCase());
  if (!fields.includes(field.toLowerCase()) && !fields.includes('*')) {
    ctx.set('Vary', `${current}, ${field}`);
  }
}

function handlePreflight(ctx, opts) {
  ctx.set('Access-Control-Allow-Methods', opts.methods.join(', '));

  const requestedHeaders = ctx.get('access-control-request-headers');
  if (requestedHeaders) {
    const allowedHeaders =
      typeof opts.allowedHeaders === 'function' ? opts.allowedHeaders(ctx) : opts.allowedHeaders;

    if (allowedHeaders) {
      ctx.set(
        'Access-Control-Allow-Headers',
        Array.isArray(allowedHeaders) ? allowedHeaders.join(', ') : allowedHeaders
      );
    }
  }

  if (opts.maxAge || opts.maxAge === 0) {
    ctx.set('Access-Control-Max-Age', opts.maxAge);
  }

  if (!opts.preflightContinue) {
    ctx.status(opts.optionsSuccessStatus).end();
  }
}

module.exports = cors;
module.exports.appendVary = appendVary;
