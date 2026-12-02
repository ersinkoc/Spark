'use strict';

/**
 * @fileoverview Layer: one middleware or route entry in a Router stack
 * @since 1.0.0
 */

const PARAM_PLACEHOLDER = '\x00PARAM\x00';
const OPTIONAL_PLACEHOLDER = '\x00OPT\x00';
const WILDCARD_PLACEHOLDER = '\x00WILD\x00';

/**
 * Compile a path pattern into a regular expression.
 *
 * Supported syntax: named parameters (`/users/:id`; names are letters, digits
 * and `_`, so `/:from-:to` and `/:file.:ext` hold two parameters), optional
 * parameter segments (`/posts/:id?` matches `/posts` and `/posts/5`) and
 * wildcards (`/files/*`, captured as `wild`). All other characters match
 * literally.
 *
 * @param {string|RegExp|Array<string|RegExp>} path - Path pattern
 * @param {Object} [options={}] - Matching options
 * @param {boolean} [options.sensitive=false] - Case-sensitive matching
 * @param {boolean} [options.strict=false] - Trailing slash is significant
 * @param {boolean} [options.end=true] - Match the whole path (routes) or a
 *   prefix ending at a segment boundary (middleware)
 * @returns {{regexp: RegExp, keys: Array<{name: string, optional: boolean}>}}
 */
function pathToRegExp(path, options = {}) {
  const { sensitive = false, strict = false, end = true } = options;
  const flags = sensitive ? '' : 'i';

  if (path instanceof RegExp) {
    return { regexp: path, keys: [] };
  }

  if (Array.isArray(path)) {
    const compiled = path.map((p) => pathToRegExp(p, options));
    return {
      regexp: new RegExp(`(?:${compiled.map((r) => r.regexp.source).join('|')})`, flags),
      keys: compiled.reduce((keys, r) => keys.concat(r.keys), []),
    };
  }

  const keys = [];
  let pattern = String(path).replace(/\\\//g, '/');

  // A trailing slash is optional unless the router is strict; middleware
  // prefixes always ignore it ('/api/' mounts like '/api').
  if ((!strict || !end) && pattern.length > 1 && pattern.endsWith('/')) {
    pattern = pattern.slice(0, -1);
  }
  if (!end && pattern === '/') {
    pattern = '';
  }

  // Protect parameters and wildcards, escape everything else, then restore.
  // An optional parameter ('/:id?') makes its whole segment optional.
  pattern = pattern.replace(/\/:(\w+)\?(?=\/|$)/g, `${OPTIONAL_PLACEHOLDER}$1`);
  pattern = pattern.replace(/:(\w+)/g, `${PARAM_PLACEHOLDER}$1`);
  pattern = pattern.replace(/\*(\w*)/g, `${WILDCARD_PLACEHOLDER}$1`);
  pattern = pattern.replace(/([.+?^${}()|[\]\\])/g, '\\$1');
  // Restore in one left-to-right pass so keys follow the capture group order.
  pattern = pattern.replace(/\x00(PARAM|OPT|WILD)\x00(\w*)/g, (match, kind, key) => {
    if (kind === 'WILD') {
      keys.push({ name: key || 'wild', optional: false });
      return '(.*)';
    }
    if (!key) {
      return match;
    }
    keys.push({ name: key, optional: kind === 'OPT' });
    // Lazy, like Express: '/:file.:ext' splits 'a.tar.gz' into 'a' and 'tar.gz'.
    return kind === 'OPT' ? '(?:/([^/]+?))?' : '([^/]+?)';
  });

  if (end) {
    pattern += strict ? '$' : '/?$';
  } else {
    // Prefix match must end at a segment boundary: '/api' matches '/api/x',
    // never '/apiary'.
    pattern += '(?=/|$)';
  }

  return {
    regexp: new RegExp(`^${pattern}`, flags),
    keys,
  };
}

/**
 * Decode a captured path parameter.
 *
 * @param {string} value - Raw (percent-encoded) value
 * @returns {string} Decoded value
 * @throws {Error} 400 error when the value is not valid percent-encoding
 * @private
 */
function decodeParam(value) {
  if (typeof value !== 'string' || value.length === 0) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch (error) {
    const err = new Error(`Failed to decode param '${value}'`);
    err.status = 400;
    err.code = 'INVALID_URL_ENCODING';
    throw err;
  }
}

/**
 * Match a path against a compiled pattern.
 *
 * @param {string} path - Request path
 * @param {RegExp} regexp - Compiled pattern
 * @param {Array<{name: string}>} keys - Parameter keys
 * @returns {false|{path: string, params: Object}} Match result
 */
function matchPath(path, regexp, keys) {
  const match = regexp.exec(path);
  if (!match) {
    return false;
  }

  const params = {};
  for (let i = 1; i < match.length && i - 1 < keys.length; i++) {
    const key = keys[i - 1];
    const value = match[i];
    if (key && key.name && value !== undefined) {
      params[key.name] = decodeParam(value);
    }
  }

  return { path: match[0], params };
}

class Layer {
  /**
   * @param {string|RegExp} path - Path pattern
   * @param {Object} options - Matching options (see pathToRegExp)
   * @param {Function} handler - Middleware or route dispatcher
   * @param {Router} [router=null] - Owning router
   */
  constructor(path, options, handler, router = null) {
    this.path = path;
    this.handler = handler;
    this.name = handler.name || '<anonymous>';
    this.options = options;
    this.route = null;
    this.method = null;
    this.router = router;
    this.regexp = pathToRegExp(path, options);
    this.keys = this.regexp.keys;
  }

  /**
   * Compile a pattern (kept for backwards compatibility).
   *
   * @param {string|RegExp} path - Path pattern
   * @param {Object} [options={}] - Matching options
   * @returns {{regexp: RegExp, keys: Array}} Compiled pattern
   */
  createDefaultRegex(path, options = {}) {
    return pathToRegExp(path, options);
  }

  /**
   * Match a request path.
   *
   * @param {string} path - Request path
   * @returns {false|{path: string, params: Object}} Match result
   * @throws {Error} 400 error for malformed percent-encoding in a parameter
   */
  match(path) {
    return matchPath(path, this.regexp.regexp, this.keys);
  }

  /**
   * Run the layer's handler.
   *
   * @param {Context} ctx - Request context
   * @param {Function} next - Continue with the next layer
   * @returns {Promise<void>}
   */
  async handle(ctx, next) {
    await this.handler(ctx, next);
  }

  /**
   * Whether this layer handles the HTTP method.
   *
   * @param {string} method - HTTP method
   * @returns {boolean}
   */
  handles_method(method) {
    if (this.method) {
      return this.method === method;
    }
    if (this.route) {
      return this.route.handles_method(method);
    }
    return true;
  }
}

module.exports = Layer;
module.exports.pathToRegExp = pathToRegExp;
module.exports.matchPath = matchPath;
