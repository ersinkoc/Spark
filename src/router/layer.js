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

const SEGMENT_KEY = /^__sparkSegment(\d+)__$/;

/**
 * Compile a matcher for a path whose segments hold several parameters
 * ('/:year-:month-:day', '/:file.:ext').
 *
 * The lazy regular expression of such a segment backtracks polynomially when
 * the rest of the path does not match (a request path made of '-' took seconds).
 * Here the regular expression captures each such segment whole, and the segment
 * is split by {@link splitSegment}, which picks the same split as the lazy
 * expression (the shortest first parameter, then the shortest second, ...) in
 * linear time.
 *
 * Patterns with wildcards or optional parameters, where a segment's position in
 * the path is not fixed, keep the regular expression alone.
 *
 * @param {*} path - Path pattern
 * @param {Object} options - Matching options (see pathToRegExp)
 * @returns {null|{regexp: RegExp, keys: Array, segments: Array}} Matcher, or
 *   null when the pattern needs none
 * @private
 */
function compileSegmentMatcher(path, options = {}) {
  if (typeof path !== 'string') return null;
  const pattern = path.replace(/\\\//g, '/');
  if (pattern.includes('*') || /\/:\w+\?(?=\/|$)/.test(pattern) || /__sparkSegment/.test(pattern)) {
    return null;
  }
  const flags = options.sensitive ? 'y' : 'iy';
  const segments = [];
  const rewritten = pattern
    .split('/')
    .map((segment) => {
      const pieces = segment.split(/:(\w+)/);
      if (pieces.length < 5) return segment; // fewer than two parameters
      const literals = pieces.filter((_, i) => i % 2 === 0);
      segments.push({
        names: pieces.filter((_, i) => i % 2 === 1),
        literals: literals.map((literal) => ({
          length: literal.length,
          regexp: new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags),
        })),
      });
      return `:__sparkSegment${segments.length - 1}__`;
    })
    .join('/');
  if (segments.length === 0) return null;
  const { regexp, keys } = pathToRegExp(rewritten, options);
  return { regexp, keys, segments };
}

/**
 * Split one path segment into the values of its parameters, choosing what the
 * lazy pattern `L0([^/]+?)L1([^/]+?)...Ln` chooses, in linear time.
 *
 * @param {string} value - Raw path segment (no '/')
 * @param {{names: string[], literals: Array<{length: number, regexp: RegExp}>}} segment
 * @returns {null|string[]} Raw parameter values, or null when the segment does not match
 * @private
 */
function splitSegment(value, segment) {
  const { literals } = segment;
  const count = literals.length - 1; // number of parameters
  const n = value.length;
  const literalAt = (index, position) => {
    const { regexp, length } = literals[index];
    if (position + length > n) return false;
    regexp.lastIndex = position;
    return regexp.test(value);
  };
  if (!literalAt(0, 0)) return null;

  // canEnd[j][p]: parameter j (1-based) may end at p, i.e. literal j matches at p
  // and the rest of the segment can follow. reachable[j][i]: some p > i qualifies.
  const canEnd = new Array(count + 2);
  const reachable = new Array(count + 2);
  for (let j = count; j >= 1; j--) {
    const ends = new Uint8Array(n + 1);
    const later = new Uint8Array(n + 2);
    for (let p = n; p >= 1; p--) {
      const next = p + literals[j].length;
      const rest = j === count ? next === n : next < n && reachable[j + 1][next] === 1;
      ends[p] = literalAt(j, p) && rest ? 1 : 0;
      later[p] = ends[p] || later[p + 1];
    }
    canEnd[j] = ends;
    // A parameter starting at i needs an end p >= i + 1
    reachable[j] = new Uint8Array(n + 1);
    for (let i = 0; i < n; i++) reachable[j][i] = later[i + 1];
  }

  let start = literals[0].length;
  if (start >= n || reachable[1][start] !== 1) return null;
  const values = [];
  for (let j = 1; j <= count; j++) {
    let end = start + 1;
    while (canEnd[j][end] !== 1) end++;
    values.push(value.slice(start, end));
    start = end + literals[j].length;
  }
  return values;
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
    this.segmentMatcher = compileSegmentMatcher(path, options);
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
    const matcher = this.segmentMatcher;
    if (!matcher) {
      return matchPath(path, this.regexp.regexp, this.keys);
    }
    const match = matcher.regexp.exec(path);
    if (!match) {
      return false;
    }
    const params = {};
    for (let i = 1; i < match.length && i - 1 < matcher.keys.length; i++) {
      const value = match[i];
      if (value === undefined) continue;
      const segmentKey = SEGMENT_KEY.exec(matcher.keys[i - 1].name);
      if (!segmentKey) {
        params[matcher.keys[i - 1].name] = decodeParam(value);
        continue;
      }
      const segment = matcher.segments[Number(segmentKey[1])];
      const values = splitSegment(value, segment);
      if (!values) {
        return false;
      }
      segment.names.forEach((name, index) => {
        params[name] = decodeParam(values[index]);
      });
    }
    return { path: match[0], params };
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
