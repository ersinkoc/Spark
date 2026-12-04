'use strict';

const crypto = require('crypto');
const { definedOptions } = require('../utils/defined-options');

function security(options = {}) {
  const opts = {
    contentSecurityPolicy: options.contentSecurityPolicy !== false,
    crossOriginEmbedderPolicy: options.crossOriginEmbedderPolicy !== false,
    crossOriginOpenerPolicy: options.crossOriginOpenerPolicy !== false,
    crossOriginResourcePolicy: options.crossOriginResourcePolicy !== false,
    dnsPrefetchControl: options.dnsPrefetchControl !== false,
    frameguard: options.frameguard !== false,
    hidePoweredBy: options.hidePoweredBy !== false,
    hsts: options.hsts !== false,
    ieNoOpen: options.ieNoOpen !== false,
    noSniff: options.noSniff !== false,
    originAgentCluster: options.originAgentCluster !== false,
    permittedCrossDomainPolicies: options.permittedCrossDomainPolicies !== false,
    referrerPolicy: options.referrerPolicy !== false,
    xssFilter: options.xssFilter !== false,
    ...definedOptions(options),
  };

  return async (ctx, next) => {
    if (opts.contentSecurityPolicy) {
      setContentSecurityPolicy(ctx, opts.contentSecurityPolicy);
    }

    if (opts.crossOriginEmbedderPolicy) {
      ctx.set('Cross-Origin-Embedder-Policy', 'require-corp');
    }

    if (opts.crossOriginOpenerPolicy) {
      ctx.set('Cross-Origin-Opener-Policy', 'same-origin');
    }

    if (opts.crossOriginResourcePolicy) {
      ctx.set('Cross-Origin-Resource-Policy', 'same-origin');
    }

    if (opts.dnsPrefetchControl) {
      ctx.set('X-DNS-Prefetch-Control', 'off');
    }

    if (opts.frameguard) {
      setFrameguard(ctx, opts.frameguard);
    }

    if (opts.hidePoweredBy) {
      ctx.removeHeader('X-Powered-By');
    }

    if (opts.hsts) {
      setHSTS(ctx, opts.hsts);
    }

    if (opts.ieNoOpen) {
      ctx.set('X-Download-Options', 'noopen');
    }

    if (opts.noSniff) {
      ctx.set('X-Content-Type-Options', 'nosniff');
    }

    if (opts.originAgentCluster) {
      ctx.set('Origin-Agent-Cluster', '?1');
    }

    if (opts.permittedCrossDomainPolicies) {
      ctx.set('X-Permitted-Cross-Domain-Policies', 'none');
    }

    if (opts.referrerPolicy) {
      setReferrerPolicy(ctx, opts.referrerPolicy);
    }

    if (opts.xssFilter) {
      ctx.set('X-XSS-Protection', '1; mode=block');
    }

    await next();
  };
}

function setContentSecurityPolicy(ctx, options) {
  const defaultPolicy = {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'https:'],
    'font-src': ["'self'"],
    'connect-src': ["'self'"],
    'media-src': ["'self'"],
    'object-src': ["'none'"],
    'child-src': ["'self'"],
    'frame-ancestors': ["'none'"],
    'form-action': ["'self'"],
    'base-uri': ["'self'"],
    'manifest-src': ["'self'"],
  };

  const policy = typeof options === 'object' ? { ...defaultPolicy, ...options } : defaultPolicy;

  const policyString = Object.keys(policy)
    .filter((key) => policy[key] !== false && policy[key] !== null && policy[key] !== undefined)
    .map((key) => `${key} ${[].concat(policy[key]).join(' ')}`.trim())
    .join('; ');

  ctx.set('Content-Security-Policy', policyString);
}

function setFrameguard(ctx, options) {
  if (options === true) {
    ctx.set('X-Frame-Options', 'DENY');
  } else if (typeof options === 'string') {
    ctx.set('X-Frame-Options', options);
  } else if (typeof options === 'object') {
    if (options.action === 'allow-from') {
      // SECURITY FIX: Validate domain to prevent header injection
      if (!options.domain || typeof options.domain !== 'string') {
        throw new Error('Frameguard domain must be a valid string');
      }

      // Check for CRLF injection attempts
      if (options.domain.includes('\r') || options.domain.includes('\n')) {
        throw new Error('Invalid domain: CRLF characters not allowed');
      }

      // Validate domain format (basic check for valid hostname)
      const domainRegex =
        /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
      if (
        !domainRegex.test(options.domain) &&
        !options.domain.startsWith('http://') &&
        !options.domain.startsWith('https://')
      ) {
        throw new Error('Invalid domain format');
      }

      ctx.set('X-Frame-Options', `ALLOW-FROM ${options.domain}`);
    } else {
      ctx.set('X-Frame-Options', options.action || 'DENY');
    }
  }
}

function setHSTS(ctx, options) {
  const defaults = {
    maxAge: 31536000, // 1 year
    includeSubDomains: true,
    preload: false,
  };

  const opts = typeof options === 'object' ? { ...defaults, ...definedOptions(options) } : defaults;

  let hstsHeader = `max-age=${opts.maxAge}`;

  if (opts.includeSubDomains) {
    hstsHeader += '; includeSubDomains';
  }

  if (opts.preload) {
    hstsHeader += '; preload';
  }

  ctx.set('Strict-Transport-Security', hstsHeader);
}

function setReferrerPolicy(ctx, options) {
  const policy = typeof options === 'string' ? options : 'no-referrer';
  ctx.set('Referrer-Policy', policy);
}

/**
 * CSRF protection middleware.
 *
 * Every client gets its own random CSRF secret: it is kept in the session
 * (`ctx.session[sessionKey]`) when a session middleware runs first, otherwise
 * in an HttpOnly, SameSite=Strict cookie (`cookieName`, default `_csrf`).
 * Tokens are `salt + HMAC(secret option, salt + client secret)`, so a token
 * issued to one client is useless for another, and a token cannot be forged
 * without the server secret.
 *
 * State-changing requests (methods not in `ignoreMethods`) must send a token in
 * the `x-csrf-token` header (`headerName`) or the `_csrf` body field
 * (`bodyName`); cookies are never accepted as the token because browsers
 * attach them to cross-site requests. Get a token for the current client with
 * `ctx.csrfToken()` (or `csrfToken(ctx)`).
 *
 * @param {Object} options - Options
 * @param {string} options.secret - Server secret (required)
 * @param {string} [options.cookieName='_csrf'] - Cookie holding the client secret when there is no session
 * @param {Object} [options.cookieOptions] - Extra options for that cookie (e.g. { secure: true })
 * @param {string} [options.headerName='x-csrf-token'] - Request header carrying the token
 * @param {string} [options.bodyName='_csrf'] - Body field carrying the token
 * @param {string} [options.sessionKey='csrfSecret'] - Session key holding the client secret
 * @param {string[]} [options.ignoreMethods=['GET','HEAD','OPTIONS']] - Methods that skip verification
 * @returns {Function} Middleware
 */
function csrf(options = {}) {
  const opts = {
    ...options,
    secret: options.secret || throwMissingCsrfSecretError(),
    cookieName: options.cookieName || '_csrf',
    headerName: (options.headerName || 'x-csrf-token').toLowerCase(),
    bodyName: options.bodyName || '_csrf',
    sessionKey: options.sessionKey || 'csrfSecret',
    ignoreMethods: (options.ignoreMethods || ['GET', 'HEAD', 'OPTIONS']).map((m) =>
      m.toUpperCase()
    ),
  };

  return async (ctx, next) => {
    const clientSecret = getClientSecret(ctx, opts);

    ctx.csrfToken = () => generateToken(clientSecret, opts.secret);
    ctx.state.csrfToken = ctx.csrfToken;

    if (opts.ignoreMethods.includes(ctx.method)) {
      return next();
    }

    const token = getTokenFromRequest(ctx, opts);

    if (!token) {
      return ctx.status(403).json({ error: 'CSRF token missing' });
    }

    if (!verifyToken(token, clientSecret, opts.secret)) {
      return ctx.status(403).json({ error: 'Invalid CSRF token' });
    }

    return next();
  };
}

function generateSecret() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Return the client's CSRF secret, creating it when missing.
 *
 * @private
 */
function getClientSecret(ctx, opts) {
  if (ctx.session) {
    if (typeof ctx.session[opts.sessionKey] !== 'string' || !ctx.session[opts.sessionKey]) {
      ctx.session[opts.sessionKey] = generateSecret();
    }
    return ctx.session[opts.sessionKey];
  }

  const existing = ctx.cookies && ctx.cookies[opts.cookieName];
  if (typeof existing === 'string' && /^[a-f0-9]{64}$/.test(existing)) {
    return existing;
  }

  const secret = generateSecret();
  ctx.setCookie(opts.cookieName, secret, {
    path: '/',
    httpOnly: true,
    sameSite: 'Strict',
    ...(opts.cookieOptions || {}),
  });
  return secret;
}

function tokenDigest(salt, clientSecret, serverSecret) {
  return crypto
    .createHmac('sha256', String(serverSecret))
    .update(`${salt}.${clientSecret}`)
    .digest('hex');
}

/**
 * Create a CSRF token bound to a client secret.
 *
 * @param {string} clientSecret - Per-client secret
 * @param {string} [serverSecret] - Server secret (defaults to the client secret)
 * @returns {string} Token (80 hex characters)
 */
function generateToken(clientSecret, serverSecret = clientSecret) {
  const salt = crypto.randomBytes(8).toString('hex');
  return salt + tokenDigest(salt, clientSecret, serverSecret);
}

/**
 * Verify a CSRF token in constant time.
 *
 * @param {string} token - Token from the request
 * @param {string} clientSecret - Per-client secret
 * @param {string} [serverSecret] - Server secret (defaults to the client secret)
 * @returns {boolean}
 */
function verifyToken(token, clientSecret, serverSecret = clientSecret) {
  if (!token || typeof token !== 'string' || !/^[a-f0-9]{80}$/.test(token) || !clientSecret) {
    return false;
  }

  const salt = token.slice(0, 16);
  const hashBuffer = Buffer.from(token.slice(16), 'hex');
  const expectedBuffer = Buffer.from(tokenDigest(salt, clientSecret, serverSecret), 'hex');

  return (
    hashBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(hashBuffer, expectedBuffer)
  );
}

function getTokenFromRequest(ctx, opts) {
  const header = ctx.get(opts.headerName);
  if (typeof header === 'string' && header) {
    return header;
  }
  const body = ctx.body;
  if (body && typeof body === 'object' && typeof body[opts.bodyName] === 'string') {
    return body[opts.bodyName];
  }
  return null;
}

/**
 * Create a CSRF token for the current client.
 *
 * Inside a request handled by the csrf() middleware this is the same as
 * `ctx.csrfToken()`.
 *
 * @param {Context} ctx - Request context
 * @param {Object} [options={}] - Must include `secret` (and `sessionKey` /
 *   `cookieName` if customised) when csrf() has not run for this request
 * @returns {string} Token
 */
function csrfToken(ctx, options = {}) {
  if (typeof ctx.csrfToken === 'function') {
    return ctx.csrfToken();
  }
  const opts = {
    ...options,
    secret: options.secret || throwMissingCsrfSecretError(),
    cookieName: options.cookieName || '_csrf',
    sessionKey: options.sessionKey || 'csrfSecret',
  };
  return generateToken(getClientSecret(ctx, opts), opts.secret);
}

function xssProtection(options = {}) {
  const opts = {
    escapeHtml: options.escapeHtml !== false,
    escapeJson: options.escapeJson !== false,
    ...definedOptions(options),
  };

  return async (ctx, next) => {
    if (opts.escapeHtml) {
      const originalHtml = ctx.html;
      ctx.html = function (data) {
        return originalHtml.call(this, escapeHtml(data));
      };
    }

    if (opts.escapeJson) {
      const originalJson = ctx.json;
      ctx.json = function (data) {
        return originalJson.call(this, escapeJsonValues(data));
      };
    }

    await next();
  };
}

function escapeHtml(text) {
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };

  return String(text).replace(/[&<>"']/g, (s) => map[s]);
}

function escapeJsonValues(obj) {
  if (typeof obj === 'string') {
    return escapeHtml(obj);
  }

  if (Array.isArray(obj)) {
    return obj.map(escapeJsonValues);
  }

  if (obj && typeof obj === 'object') {
    const escaped = {};
    for (const [key, value] of Object.entries(obj)) {
      // defineProperty keeps an own "__proto__" key from replacing the prototype
      Object.defineProperty(escaped, key, {
        value: escapeJsonValues(value),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return escaped;
  }

  return obj;
}

/**
 * Reject requests whose Content-Length exceeds a limit (413).
 *
 * Only the declared Content-Length is checked; chunked bodies have none, so
 * use bodyParser's `limit` (which counts the bytes actually received) to cap
 * those.
 *
 * @param {Object} [options={}] - Options
 * @param {number} [options.limit=1048576] - Maximum Content-Length in bytes
 * @param {string} [options.message] - Message in the error response
 * @param {number} [options.statusCode=413] - Status code
 * @returns {Function} Middleware
 */
function requestSizeLimit(options = {}) {
  const opts = {
    limit: options.limit || 1024 * 1024, // 1MB
    message: options.message || 'Request too large',
    statusCode: options.statusCode || 413,
    ...definedOptions(options),
  };

  return async (ctx, next) => {
    const contentLength = parseInt(ctx.get('content-length') || '0', 10);

    if (contentLength > opts.limit) {
      return ctx.status(opts.statusCode).json({
        error: 'Request Too Large',
        message: opts.message,
      });
    }

    await next();
  };
}

function throwMissingCsrfSecretError() {
  throw new Error(
    'CSRF secret is required for security. ' +
      'Please provide a secret in the csrf options: ' +
      'csrf({ secret: "your-secret-here" })'
  );
}

module.exports = security;
module.exports.csrf = csrf;
module.exports.csrfToken = csrfToken;
module.exports.xssProtection = xssProtection;
module.exports.requestSizeLimit = requestSizeLimit;
