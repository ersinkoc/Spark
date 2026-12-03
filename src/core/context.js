'use strict';

/**
 * @fileoverview Context class for handling HTTP requests and responses in Spark Framework
 * @author Spark Framework Team
 * @since 1.0.0
 * @version 1.0.0
 */

const { URL } = require('url');
const querystring = require('querystring');
const { pipeline } = require('stream');

/**
 * Context class that wraps HTTP request and response objects
 *
 * The Context class provides a unified interface for handling HTTP requests and responses.
 * It parses incoming request data, provides helper methods for setting headers and status codes,
 * and includes convenience methods for sending various types of responses.
 *
 * @class Context
 * @since 1.0.0
 *
 * @example
 * // In a middleware or route handler
 * app.get('/users/:id', (ctx) => {
 *   const userId = ctx.params.id;
 *   const userAgent = ctx.get('user-agent');
 *
 *   ctx.set('X-Response-Time', '10ms');
 *   ctx.json({ id: userId, userAgent });
 * });
 *
 * @example
 * // Working with cookies
 * app.post('/login', (ctx) => {
 *   const { username, password } = ctx.body;
 *
 *   if (authenticate(username, password)) {
 *     ctx.setCookie('session', 'abc123', {
 *       httpOnly: true,
 *       secure: true,
 *       maxAge: 3600000
 *     });
 *     ctx.json({ success: true });
 *   } else {
 *     ctx.status(401).json({ error: 'Invalid credentials' });
 *   }
 * });
 */
class Context {
  /**
   * Create a new Context instance
   *
   * @param {http.IncomingMessage} req - The HTTP request object
   * @param {http.ServerResponse} res - The HTTP response object
   * @param {Application} app - The Spark application instance
   *
   * @since 1.0.0
   *
   * @example
   * // Context is typically created automatically by the framework
   * const ctx = new Context(req, res, app);
   */
  constructor(req, res, app) {
    /**
     * The HTTP request object
     * @type {http.IncomingMessage}
     * @readonly
     */
    this.req = req;

    /**
     * The HTTP response object
     * @type {http.ServerResponse}
     * @readonly
     */
    this.res = res;

    /**
     * The Spark application instance
     * @type {Application}
     * @readonly
     */
    this.app = app;

    /**
     * Whether a response has been sent
     * @type {boolean}
     * @readonly
     */
    this.responded = false;

    /**
     * The HTTP status code for the response
     * @type {number}
     */
    this.statusCode = 200;

    this.initializeUrl();
    this.initializeHeaders();
    this.initializeQuery();
    this.initializeCookies();

    /**
     * Route parameters extracted from the URL
     * @type {Object}
     * @example
     * // For route '/users/:id' with URL '/users/123'
     * ctx.params.id // '123'
     */
    this.params = {};

    /**
     * Parsed request body
     * @type {*}
     */
    this.body = null;

    /**
     * Uploaded files (when using multipart/form-data)
     * @type {Object|null}
     */
    this.files = null;

    /**
     * Session data (when session middleware is used)
     * @type {Object|null}
     */
    this.session = null;

    /**
     * Application state for storing custom data
     * @type {Object}
     */
    this.state = {};
  }

  /**
   * Initialize URL-related properties from the request
   *
   * Parses the request URL and extracts path, method, and other URL components.
   * Handles malformed URLs by throwing an appropriate error.
   *
   * @private
   * @throws {Error} When the URL cannot be parsed
   * @since 1.0.0
   */
  initializeUrl() {
    // Use optional chaining to safely access connection properties
    const protocol = this.req.connection?.encrypted ? 'https' : 'http';
    const host = this.req.headers?.host || 'localhost';

    try {
      /**
       * Parsed URL object
       * @type {URL|null}
       * @readonly
       */
      this.url = new URL(this.req.url, `${protocol}://${host}`);

      /**
       * Request path (pathname without query string)
       * @type {string}
       * @readonly
       */
      this.path = this.url.pathname;
    } catch (error) {
      // Handle malformed URLs - throw proper error instead of just logging
      this.url = null;
      this.path = '/';
      this.statusCode = 400;
      this.body = { error: 'Invalid URL format' };
      throw new Error(`Failed to parse URL: ${error.message}`, { cause: error });
    }

    /**
     * HTTP method (GET, POST, PUT, etc.)
     * @type {string}
     * @readonly
     */
    this.method = this.req.method?.toUpperCase() || 'GET';

    /**
     * Original request URL including query string
     * @type {string}
     * @readonly
     */
    this.originalUrl = this.req.url;
  }

  /**
   * Initialize request and response headers
   *
   * Copies request headers and initializes response headers object.
   *
   * @private
   * @since 1.0.0
   */
  initializeHeaders() {
    /**
     * Request headers (lowercase keys)
     * @type {Object}
     * @readonly
     */
    this.headers = { ...this.req.headers };

    /**
     * Response headers to be sent
     * @type {Object}
     * @private
     */
    this.responseHeaders = {};
  }

  /**
   * Initialize query string parameters
   *
   * Parses the URL query string into an object.
   *
   * @private
   * @since 1.0.0
   */
  initializeQuery() {
    /**
     * Parsed query string parameters
     * @type {Object}
     * @readonly
     * @example
     * // For URL '/search?q=hello&limit=10'
     * ctx.query.q // 'hello'
     * ctx.query.limit // '10'
     */
    // Use null-prototype object to prevent prototype pollution
    this.query = Object.create(null);

    if (this.url && this.url.search) {
      const parsed = querystring.parse(this.url.search.slice(1));

      // Filter out dangerous prototype pollution keys
      const dangerousKeys = ['__proto__', 'constructor', 'prototype'];

      for (const [key, value] of Object.entries(parsed)) {
        // Skip dangerous keys that could cause prototype pollution
        if (!dangerousKeys.includes(key) && !key.includes('__proto__')) {
          this.query[key] = value;
        }
      }
    }
  }

  /**
   * Initialize cookies from the request
   *
   * Parses the Cookie header and decodes cookie values.
   * Malformed cookies are skipped and logged.
   *
   * @private
   * @since 1.0.0
   */
  initializeCookies() {
    /**
     * Parsed cookies from the request
     * @type {Object}
     * @readonly
     * @example
     * // For Cookie header 'session=abc123; theme=dark'
     * ctx.cookies.session // 'abc123'
     * ctx.cookies.theme // 'dark'
     */
    // Null prototype, as for ctx.query: a cookie named "__proto__" is stored like any
    // other, and names that were not sent (e.g. "toString") read as undefined
    this.cookies = Object.create(null);
    const cookieHeader = this.req.headers.cookie;
    if (cookieHeader) {
      cookieHeader.split(';').forEach((cookie) => {
        const trimmed = cookie.trim();
        // SECURITY: Split only on first '=' to preserve cookie values containing '='
        const eqIndex = trimmed.indexOf('=');

        if (eqIndex === -1) {
          // Cookie without value (flag cookie)
          if (trimmed) {
            this.cookies[trimmed] = true;
          }
          return;
        }

        const name = trimmed.substring(0, eqIndex);
        const value = trimmed.substring(eqIndex + 1);

        if (name && value !== undefined) {
          try {
            this.cookies[name] = decodeURIComponent(value);
          } catch (error) {
            // If decoding fails, use raw value (might be unencoded)
            this.cookies[name] = value;
          }
        }
      });
    }
  }

  /**
   * Get a request header value
   *
   * @param {string} headerName - The header name (case-insensitive)
   * @returns {string|undefined} The header value or undefined if not present
   *
   * @since 1.0.0
   *
   * @example
   * const userAgent = ctx.get('User-Agent');
   * const contentType = ctx.get('content-type');
   */
  get(headerName) {
    return this.headers[headerName.toLowerCase()];
  }

  /**
   * Set a response header
   *
   * Sets a response header with validation for security and RFC compliance.
   * Header names and values are validated to prevent injection attacks.
   *
   * @param {string} headerName - The header name
   * @param {string|number} value - The header value
   * @returns {Context} The context instance for method chaining
   *
   * @throws {Error} When header name or value is invalid
   *
   * @since 1.0.0
   *
   * @example
   * ctx.set('Content-Type', 'application/json');
   * ctx.set('X-Response-Time', '10ms');
   *
   * @example
   * // Method chaining
   * ctx.set('Content-Type', 'text/html')
   *    .set('Cache-Control', 'no-cache');
   */
  set(headerName, value) {
    // Validate header name
    if (!headerName || typeof headerName !== 'string') {
      throw new Error('Header name must be a non-empty string');
    }

    // Validate header name format (RFC 7230)
    if (!/^[!#$%&'*+\-.0-9A-Z^_`a-z|~]+$/.test(headerName)) {
      throw new Error(`Invalid header name: ${headerName}`);
    }

    // Validate header value
    if (value !== undefined && value !== null) {
      const stringValue = String(value);
      // Check for invalid characters in header value (CRLF and null byte)
      if (/[\r\n\x00]/.test(stringValue)) {
        throw new Error('Header value cannot contain CRLF or null characters');
      }
      // Check header value length
      if (stringValue.length > 8192) {
        throw new Error('Header value too long (max 8192 characters)');
      }
      this.responseHeaders[headerName.toLowerCase()] = stringValue;
    }

    return this;
  }

  /**
   * Alias for set() method
   *
   * @param {string} name - The header name
   * @param {string|number} value - The header value
   * @returns {Context} The context instance for method chaining
   *
   * @since 1.0.0
   * @see {@link Context#set}
   */
  setHeader(name, value) {
    return this.set(name, value);
  }

  /**
   * Get a response header value
   *
   * @param {string} name - The header name (case-insensitive)
   * @returns {string|undefined} The header value or undefined if not set
   *
   * @since 1.0.0
   *
   * @example
   * ctx.set('Content-Type', 'application/json');
   * const contentType = ctx.getHeader('content-type'); // 'application/json'
   */
  getHeader(name) {
    return this.responseHeaders[name.toLowerCase()];
  }

  /**
   * Remove a response header
   *
   * @param {string} name - The header name (case-insensitive)
   * @returns {Context} The context instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * ctx.removeHeader('X-Powered-By');
   */
  removeHeader(name) {
    delete this.responseHeaders[name.toLowerCase()];
    return this;
  }

  /**
   * Set the HTTP status code
   *
   * @param {number|string} code - HTTP status code (100-599)
   * @returns {Context} The context instance for method chaining
   *
   * @throws {Error} When status code is invalid
   *
   * @since 1.0.0
   *
   * @example
   * ctx.status(200); // OK
   * ctx.status(404); // Not Found
   * ctx.status(500); // Internal Server Error
   *
   * @example
   * // Method chaining
   * ctx.status(201).json({ id: 123, name: 'User' });
   */
  status(code) {
    // BUG FIX: Strict type validation - reject non-integer inputs
    // parseInt("200abc") would silently convert to 200, masking bugs
    if (typeof code !== 'number' || !Number.isInteger(code)) {
      // Try to parse if it's a string, but validate strictly
      if (typeof code === 'string') {
        // Check if the string is purely numeric
        if (!/^\d+$/.test(code.trim())) {
          throw new Error(`Invalid status code: ${code}. Must be an integer between 100 and 599`);
        }
        code = parseInt(code, 10);
      } else {
        throw new Error(`Invalid status code type: ${typeof code}. Must be a number`);
      }
    }

    // Validate status code range
    if (code < 100 || code > 599) {
      throw new Error(`Invalid status code: ${code}. Must be between 100 and 599`);
    }

    this.statusCode = code;
    return this;
  }

  /**
   * Redirect to a URL
   *
   * Sets the Location header and status code, then ends the response.
   *
   * @param {string} url - The URL to redirect to
   * @param {number} [status=302] - HTTP status code for redirect
   * @returns {Context} The context instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * // Temporary redirect (302)
   * ctx.redirect('/login');
   *
   * @example
   * // Permanent redirect (301)
   * ctx.redirect('/new-path', 301);
   */
  redirect(url, status = 302) {
    // Validate redirect URL
    if (!url || typeof url !== 'string') {
      throw new Error('Invalid redirect URL');
    }

    // Check for CRLF injection
    if (/[\r\n]/.test(url)) {
      throw new Error('Invalid redirect URL contains CRLF characters');
    }

    // SECURITY: Validate protocol to prevent XSS via javascript:, data:, etc.
    const dangerousProtocols = ['javascript:', 'data:', 'vbscript:', 'file:', 'about:'];
    const lowerUrl = url.toLowerCase();
    if (dangerousProtocols.some((proto) => lowerUrl.startsWith(proto))) {
      throw new Error(`Redirect to ${lowerUrl.split(':')[0]}: protocol is not allowed`);
    }

    // Resolve against a placeholder origin: relative paths stay on it, while
    // absolute ('https://x'), protocol-relative ('//x') and backslash
    // ('/\\x', which browsers treat as '//x') URLs leave it.
    const placeholderHost = 'spark-redirect.invalid';
    let target;
    try {
      target = new URL(url, `http://${placeholderHost}`);
    } catch (error) {
      throw new Error(`Invalid redirect URL: ${error.message}`, { cause: error });
    }

    if (target.hostname !== placeholderHost) {
      if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        throw new Error(`Redirect to ${target.protocol.replace(':', '')}: protocol is not allowed`);
      }
    }

    // Redirects to the request's own host (e.g. http -> https) are not external
    const external =
      target.hostname !== placeholderHost &&
      target.hostname.toLowerCase() !== String(this.hostname()).toLowerCase();

    if (external) {
      const allowedDomains = this.app?.settings?.allowedRedirectDomains || [];
      const allowOpenRedirects = this.app?.settings?.allowOpenRedirects === true;

      if (allowedDomains.length > 0) {
        const isAllowed = allowedDomains.some((domain) => {
          if (typeof domain === 'string') {
            return target.hostname === domain || target.hostname.endsWith(`.${domain}`);
          }
          if (domain instanceof RegExp) {
            return domain.test(target.hostname);
          }
          return false;
        });

        if (!isAllowed) {
          throw new Error('Redirect to external domain not allowed');
        }
      } else if (!allowOpenRedirects) {
        throw new Error(
          'External redirects require allowedRedirectDomains configuration or allowOpenRedirects: true'
        );
      }
    }

    this.status(status);
    this.set('Location', url);
    this.end();
    return this;
  }

  /**
   * Send a JSON response
   *
   * Sets the Content-Type header to application/json and sends the data as JSON.
   *
   * @param {*} data - The data to send as JSON
   * @returns {Context} The context instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * ctx.json({ message: 'Hello World' });
   *
   * @example
   * // With status code
   * ctx.status(201).json({ id: 123, name: 'User' });
   */
  json(data) {
    this.set('Content-Type', 'application/json');
    this.send(JSON.stringify(data));
    return this;
  }

  /**
   * Send a plain text response
   *
   * Sets the Content-Type header to text/plain and sends the data as text.
   *
   * @param {string} data - The text data to send
   * @returns {Context} The context instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * ctx.text('Hello World');
   *
   * @example
   * // With status code
   * ctx.status(200).text('Success');
   */
  text(data) {
    this.set('Content-Type', 'text/plain');
    this.send(data);
    return this;
  }

  /**
   * Send an HTML response
   *
   * Sets the Content-Type header to text/html and sends the data as HTML.
   *
   * @param {string} data - The HTML data to send
   * @returns {Context} The context instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * ctx.html('<h1>Hello World</h1>');
   *
   * @example
   * // With status code
   * ctx.status(200).html('<p>Welcome!</p>');
   */
  html(data) {
    this.set('Content-Type', 'text/html');
    this.send(data);
    return this;
  }

  /**
   * Send a response with data
   *
   * Sends the response with the specified data. This method is called by other
   * response methods like json(), text(), and html(). Once called, no further
   * response methods can be used.
   *
   * @param {*} data - The data to send
   * @returns {Context} The context instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * ctx.send('Hello World');
   * ctx.send(Buffer.from('binary data'));
   */
  send(data) {
    if (this.responded) {
      return this;
    }

    this.responded = true;
    this.writeHeaders();

    if (data === null || data === undefined) {
      this.res.end();
    } else if (typeof data === 'string' || Buffer.isBuffer(data)) {
      this.res.end(data);
    } else {
      this.res.end(String(data));
    }

    return this;
  }

  /**
   * End the response
   *
   * Ends the response optionally with data. This is an alias for send().
   *
   * @param {*} [data] - Optional data to send before ending
   * @returns {Context} The context instance for method chaining
   *
   * @since 1.0.0
   *
   * @example
   * ctx.status(204).end(); // No content
   * ctx.end('Final message');
   */
  end(data) {
    if (data) {
      this.send(data);
    } else {
      this.send();
    }
    return this;
  }

  /**
   * Copy the status code and headers set on the context to the response.
   *
   * @private
   */
  writeHeaders() {
    if (this.res.headersSent) {
      return;
    }
    this.res.statusCode = this.statusCode;
    Object.keys(this.responseHeaders).forEach((name) => {
      this.res.setHeader(name, this.responseHeaders[name]);
    });
  }

  /**
   * Send a readable stream as the response body.
   *
   * The status code and headers set on the context are sent first. The stream
   * is piped with backpressure; if the client disconnects, the source stream is
   * destroyed. The returned promise settles when the response has finished or
   * the connection closed.
   *
   * @param {import('stream').Readable} readable - Body stream
   * @returns {Promise<void>} Resolves when done; rejects if the source stream fails
   *
   * @since 1.2.0
   *
   * @example
   * app.get('/download', (ctx) => {
   *   ctx.set('Content-Type', 'application/octet-stream');
   *   return ctx.stream(fs.createReadStream('big.bin'));
   * });
   */
  stream(readable) {
    if (this.responded) {
      readable.destroy();
      return Promise.resolve();
    }
    this.responded = true;
    this.writeHeaders();

    if (this.method === 'HEAD') {
      readable.destroy();
      this.res.end();
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      pipeline(readable, this.res, (error) => {
        if (!error || error.code === 'ERR_STREAM_PREMATURE_CLOSE' || this.res.destroyed) {
          // Finished, or the client went away (nothing left to send).
          resolve();
        } else {
          reject(error);
        }
      });
    });
  }

  setCookie(name, value, options = {}) {
    // Validate cookie name
    if (!name || typeof name !== 'string') {
      throw new Error('Cookie name must be a non-empty string');
    }

    // SECURITY: Validate cookie name length (RFC 6265 recommends max 4096 bytes total)
    if (name.length > 256) {
      throw new Error(`Cookie name too long: ${name.length} bytes (max 256)`);
    }

    // Validate cookie name format (RFC 6265)
    if (!/^[!#$%&'*+\-.0-9A-Z^_`a-z|~]+$/.test(name)) {
      throw new Error(`Invalid cookie name: ${name}`);
    }

    // Check for control characters in cookie name
    if (/[\x00-\x1F\x7F]/.test(name)) {
      throw new Error('Cookie name cannot contain control characters');
    }

    // Validate cookie value
    if (value === null || value === undefined) {
      value = '';
    }

    // Convert value to string and check for invalid characters
    const stringValue = String(value);

    // SECURITY: Validate cookie value length
    if (stringValue.length > 4096) {
      throw new Error(`Cookie value too long: ${stringValue.length} bytes (max 4096)`);
    }

    if (/[\x00-\x1F\x7F]/.test(stringValue)) {
      throw new Error('Cookie value cannot contain control characters');
    }

    let cookieString = `${name}=${encodeURIComponent(value)}`;

    if (options.domain) {
      // SECURITY: Validate domain to prevent CRLF injection
      const domain = String(options.domain);
      if (/[\r\n]/.test(domain)) {
        throw new Error('Cookie domain cannot contain CRLF characters');
      }
      cookieString += `; Domain=${domain}`;
    }

    if (options.path) {
      // SECURITY: Validate path to prevent CRLF injection
      const path = String(options.path);
      if (/[\r\n]/.test(path)) {
        throw new Error('Cookie path cannot contain CRLF characters');
      }
      cookieString += `; Path=${path}`;
    }

    if (options.expires) {
      cookieString += `; Expires=${options.expires.toUTCString()}`;
    }

    if (options.maxAge !== undefined && options.maxAge !== null) {
      // maxAge is in milliseconds (like Express); Max-Age is in seconds
      const maxAge = Number(options.maxAge);
      if (!Number.isFinite(maxAge)) {
        throw new Error(`Invalid cookie maxAge: ${options.maxAge}`);
      }
      cookieString += `; Max-Age=${Math.max(0, Math.floor(maxAge / 1000))}`;
    }

    if (options.httpOnly) {
      cookieString += '; HttpOnly';
    }

    if (options.secure) {
      cookieString += '; Secure';
    }

    if (options.sameSite !== undefined) {
      // BUG FIX: Handle empty string and validate length before charAt
      const sameSiteStr = String(options.sameSite);
      if (!sameSiteStr || sameSiteStr.length === 0) {
        throw new Error('SameSite value cannot be empty');
      }

      const validSameSite = ['Strict', 'Lax', 'None'];
      const sameSiteValue =
        sameSiteStr.charAt(0).toUpperCase() + sameSiteStr.slice(1).toLowerCase();

      if (!validSameSite.includes(sameSiteValue)) {
        throw new Error(
          `Invalid SameSite value: ${options.sameSite}. Must be 'Strict', 'Lax', or 'None'`
        );
      }
      cookieString += `; SameSite=${sameSiteValue}`;
    }

    const existingCookies = this.responseHeaders['set-cookie'] || [];
    if (Array.isArray(existingCookies)) {
      existingCookies.push(cookieString);
      this.responseHeaders['set-cookie'] = existingCookies;
    } else if (existingCookies) {
      this.responseHeaders['set-cookie'] = [existingCookies, cookieString];
    } else {
      this.responseHeaders['set-cookie'] = [cookieString];
    }

    return this;
  }

  clearCookie(name, options = {}) {
    const clearOptions = {
      ...options,
      expires: new Date(0),
      maxAge: 0,
    };
    return this.setCookie(name, '', clearOptions);
  }

  /**
   * Whether the request Content-Type matches a media type.
   *
   * Compares the media type (parameters such as `charset` are ignored, case
   * does not matter). `type` may be a full type (`application/json`), a
   * wildcard (`*` as type or subtype, e.g. `text/*`) or a shorthand: `json`,
   * `form`, `multipart`, `text`, `html`, `xml`.
   *
   * @param {string} type - Media type, wildcard or shorthand
   * @returns {boolean}
   *
   * @example
   * // Content-Type: application/json; charset=utf-8
   * ctx.is('json');             // true
   * ctx.is('application/*');    // true
   * ctx.is('application/jsonp'); // false
   */
  is(type) {
    const contentType = parseMediaRange(this.get('content-type'));
    const target = parseMediaRange(normalizeMediaType(type));
    if (!contentType || !target) return false;

    return (
      (target.type === '*' || target.type === contentType.type) &&
      (target.subtype === '*' || target.subtype === contentType.subtype)
    );
  }

  /**
   * Choose the best of `types` for the request's Accept header.
   *
   * Follows HTTP content negotiation: q-values (`q=0` means "not
   * acceptable"), wildcards (`*` as type or subtype, e.g. `text/*`) with the most specific matching
   * range deciding a type's quality, then the order of the Accept header and
   * of `types`. Types may be full media types or shorthands (`json`, `html`,
   * `text`, `form`, `multipart`, `xml`); the matching entry of `types` is
   * returned as given. Without an Accept header the first type is returned.
   *
   * @param {string|string[]} types - Types the handler can produce
   * @returns {string|false} The best type, or false when none is acceptable
   *
   * @example
   * // Accept: text/html;q=0.5, application/json
   * ctx.accepts(['html', 'json']); // 'json'
   */
  accepts(types) {
    const offered = (
      typeof types === 'string' ? [types] : Array.isArray(types) ? types : []
    ).filter((type) => typeof type === 'string');
    if (offered.length === 0) return false;

    const header = this.get('accept');
    if (!header || !header.trim()) return offered[0];

    const ranges = header
      .split(',')
      .map((part, index) => {
        const range = parseMediaRange(part);
        return range && { ...range, index };
      })
      .filter(Boolean);

    let best = null;
    offered.forEach((type, offerIndex) => {
      const media = parseMediaRange(normalizeMediaType(type));
      if (!media) return;
      // The most specific matching range decides the quality.
      let match = null;
      for (const range of ranges) {
        const typeMatches = range.type === '*' || range.type === media.type;
        const subtypeMatches = range.subtype === '*' || range.subtype === media.subtype;
        if (!typeMatches || !subtypeMatches) continue;
        const specificity = (range.type === '*' ? 0 : 2) + (range.subtype === '*' ? 0 : 1);
        if (!match || specificity > match.specificity) {
          match = { q: range.q, specificity, index: range.index };
        }
      }
      if (!match || match.q <= 0) return;
      const candidate = {
        type,
        q: match.q,
        specificity: match.specificity,
        index: match.index,
        offerIndex,
      };
      if (
        !best ||
        candidate.q > best.q ||
        (candidate.q === best.q && candidate.specificity > best.specificity) ||
        (candidate.q === best.q &&
          candidate.specificity === best.specificity &&
          candidate.index < best.index)
      ) {
        best = candidate;
      }
    });

    return best ? best.type : false;
  }

  /**
   * Whether the client's cached copy is still valid (the response may be 304).
   *
   * Compares If-None-Match with the response ETag (it takes precedence) or
   * If-Modified-Since with the response Last-Modified, so set those headers
   * first. Without conditional request headers the request is never fresh.
   *
   * @returns {boolean}
   */
  fresh() {
    const method = this.method;
    const status = this.statusCode;

    if (method !== 'GET' && method !== 'HEAD') return false;
    if (!((status >= 200 && status < 300) || status === 304)) return false;

    const noneMatch = this.get('if-none-match');
    const modifiedSince = this.get('if-modified-since');
    if (!noneMatch && !modifiedSince) return false;

    const cacheControl = this.get('cache-control');
    if (cacheControl && /(?:^|,)\s*no-cache\s*(?:,|$)/i.test(cacheControl)) return false;

    if (noneMatch) {
      if (noneMatch.trim() === '*') return true;
      const etag = this.getHeader('etag');
      if (!etag) return false;
      const weakless = (tag) => String(tag).trim().replace(/^W\//, '');
      return noneMatch.split(',').some((tag) => weakless(tag) === weakless(etag));
    }

    const lastModified = Date.parse(this.getHeader('last-modified'));
    const since = Date.parse(modifiedSince);
    return !Number.isNaN(lastModified) && !Number.isNaN(since) && lastModified <= since;
  }

  stale() {
    return !this.fresh();
  }

  secure() {
    return this.req.connection.encrypted;
  }

  xhr() {
    return this.get('x-requested-with') === 'XMLHttpRequest';
  }

  /**
   * Validate if a string is a valid IP address (IPv4 or IPv6)
   * @param {string} ip - IP address to validate
   * @returns {boolean} True if valid IP address
   * @private
   */
  _isValidIP(ip) {
    if (!ip || typeof ip !== 'string') return false;

    // Basic IPv4 validation
    const ipv4 = /^(\d{1,3}\.){3}\d{1,3}$/;
    if (ipv4.test(ip)) {
      const octets = ip.split('.');
      return octets.every((o) => {
        const num = parseInt(o, 10);
        return num >= 0 && num <= 255;
      });
    }

    // Basic IPv6 validation (simplified)
    const ipv6 = /^([\da-fA-F]{0,4}:){2,7}[\da-fA-F]{0,4}$/;
    return ipv6.test(ip);
  }

  /**
   * Get the client IP address
   * WARNING: Only trust X-Forwarded-For if app.settings.trustProxy is enabled
   * @returns {string} Client IP address
   */
  ip() {
    const trustProxy = this.app?.settings?.trustProxy || false;

    // Only use forwarded headers if proxy trust is enabled
    if (trustProxy) {
      const forwarded = this.get('x-forwarded-for');
      if (forwarded) {
        // X-Forwarded-For contains client IP as first entry
        const ips = forwarded.split(/\s*,\s*/);
        const clientIP = ips[0]?.trim();
        if (clientIP && this._isValidIP(clientIP)) {
          return clientIP;
        }
      }

      const realIP = this.get('x-real-ip');
      if (realIP && this._isValidIP(realIP)) {
        return realIP;
      }
    }

    // Fall back to connection IP
    return this.req.connection?.remoteAddress || this.req.socket?.remoteAddress || '0.0.0.0';
  }

  /**
   * Get all IPs in the X-Forwarded-For chain
   * WARNING: Only trust X-Forwarded-For if app.settings.trustProxy is enabled
   * @returns {string[]} Array of IP addresses
   */
  ips() {
    const trustProxy = this.app?.settings?.trustProxy || false;

    if (!trustProxy) {
      const singleIP = this.ip();
      return singleIP !== '0.0.0.0' ? [singleIP] : [];
    }

    const forwarded = this.get('x-forwarded-for');
    if (!forwarded) {
      const singleIP = this.ip();
      return singleIP !== '0.0.0.0' ? [singleIP] : [];
    }

    return forwarded
      .split(/\s*,\s*/)
      .map((ip) => ip.trim())
      .filter((ip) => ip && this._isValidIP(ip));
  }

  protocol() {
    return this.req.connection.encrypted ? 'https' : 'http';
  }

  host() {
    return this.get('host') || 'localhost';
  }

  hostname() {
    const host = this.host();
    if (host.startsWith('[')) {
      // IPv6 literal: [::1]:8080
      const end = host.indexOf(']');
      return end === -1 ? host : host.slice(0, end + 1);
    }
    return host.split(':')[0];
  }

  port() {
    const host = this.host();
    const portMatch = host.match(/:(\d+)$/);
    return portMatch ? parseInt(portMatch[1], 10) : this.secure() ? 443 : 80;
  }

  subdomains() {
    const hostname = this.hostname();
    const parts = hostname.split('.');
    return parts.length > 2 ? parts.slice(0, -2).reverse() : [];
  }

  type() {
    const contentType = this.get('content-type');
    return contentType ? contentType.split(';')[0] : '';
  }

  charset() {
    const contentType = this.get('content-type');
    if (!contentType) return '';

    const match = contentType.match(/charset=([^;]+)/);
    return match ? match[1] : '';
  }

  length() {
    const contentLength = this.get('content-length');
    return contentLength ? parseInt(contentLength, 10) : 0;
  }

  toString() {
    return `${this.method} ${this.originalUrl}`;
  }

  toJSON() {
    return {
      method: this.method,
      url: this.originalUrl,
      path: this.path,
      query: this.query,
      params: this.params,
      headers: this.headers,
      cookies: this.cookies,
      statusCode: this.statusCode,
      responded: this.responded,
    };
  }

  /**
   * Initialize context with new request/response (for object pooling)
   * @param {IncomingMessage} req - HTTP request
   * @param {ServerResponse} res - HTTP response  
   * @param {Application} app - Spark application
   */
  init(req, res, app) {
    this.req = req;
    this.res = res;
    this.app = app;
    this.responded = false;
    this.statusCode = 200;

    this.initializeUrl();
    this.initializeHeaders();
    this.initializeQuery();
    this.initializeCookies();

    this.params = {};
    this.body = null;
    this.files = null;
    this.session = null;
    this.state = {};
  }

  /**
   * Reset context for object pooling
   */
  reset() {
    this.req = null;
    this.res = null;
    this.app = null;
    this.responded = false;
    this.statusCode = 200;
    this.url = null;
    this.path = null;
    this.method = null;
    this.originalUrl = null;
    this.headers = {};
    this.responseHeaders = {};
    this.query = {};
    this.cookies = {};
    this.params = {};
    this.body = null;
    this.files = null;
    this.session = null;
    this.state = {};
  }
}

const MEDIA_TYPE_SHORTHANDS = {
  json: 'application/json',
  form: 'application/x-www-form-urlencoded',
  urlencoded: 'application/x-www-form-urlencoded',
  multipart: 'multipart/form-data',
  text: 'text/plain',
  html: 'text/html',
  xml: 'application/xml',
};

/**
 * Expand a shorthand (`json`) to its media type.
 *
 * @param {string} type - Media type or shorthand
 * @returns {string}
 * @private
 */
function normalizeMediaType(type) {
  if (typeof type !== 'string') return '';
  const lower = type.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MEDIA_TYPE_SHORTHANDS, lower)
    ? MEDIA_TYPE_SHORTHANDS[lower]
    : lower;
}

/**
 * Parse `type/subtype; q=0.5; ...` into its lower-cased parts and quality.
 *
 * @param {string} value - Media type or media range
 * @returns {{type: string, subtype: string, q: number}|null} null when malformed
 * @private
 */
function parseMediaRange(value) {
  if (typeof value !== 'string') return null;
  const [mediaType, ...params] = value.split(';');
  const match = /^([\w!#$%&'*+.^`|~-]+)\/([\w!#$%&'*+.^`|~-]+)$/.exec(
    mediaType.trim().toLowerCase()
  );
  if (!match) return null;
  let q = 1;
  for (const param of params) {
    const [name, raw] = param.split('=').map((part) => part && part.trim());
    if (name && name.toLowerCase() === 'q') {
      const parsed = Number(raw);
      q = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), 1) : 1;
    }
  }
  return { type: match[1], subtype: match[2], q };
}

module.exports = Context;
