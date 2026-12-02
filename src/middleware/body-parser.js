'use strict';

/**
 * @fileoverview Body parsing middleware for Spark Framework
 * @author Spark Framework Team
 * @since 1.0.0
 * @version 1.0.0
 */

const querystring = require('querystring');
const zlib = require('zlib');
const { safeJSONParse } = require('../utils/safe-json');

/** @constant {number} Default size limit for request bodies (1MB) */
const DEFAULT_LIMIT = 1024 * 1024; // 1MB

const SIZE_UNITS = { b: 1, kb: 1024, mb: 1024 * 1024, gb: 1024 * 1024 * 1024 };

/**
 * Create a body parsing middleware
 *
 * Automatically parses request bodies based on Content-Type header.
 * Supports JSON, URL-encoded, multipart/form-data, text, and raw binary data.
 * Provides security features like size limits and content validation.
 *
 * Bodies larger than `limit` (after decompression) are rejected with 413,
 * malformed bodies with 400, unsupported Content-Encoding with 415. Errors
 * thrown by later middleware or handlers are not caught here; they reach the
 * application error handler. JSON `__proto__` keys are dropped.
 *
 * @param {Object} [options={}] - Body parser configuration options
 * @param {number|string} [options.limit=1048576] - Maximum body size: bytes, or a string such as '100kb' or '5mb'
 * @param {string} [options.type='auto'] - Body type to parse ('auto', 'json', 'urlencoded', 'multipart', 'text', 'raw');
 *   a fixed type parses only requests whose Content-Type matches it (or that send no Content-Type)
 * @param {string} [options.encoding='utf8'] - Text encoding for parsing
 * @param {boolean} [options.inflate=true] - Decompress gzip/deflate/br request bodies
 * @param {Function} [options.verify] - Called as verify(req, res, body) after parsing; throwing rejects the request with 400
 * @returns {Function} Express-style middleware function
 *
 * @since 1.0.0
 *
 * @example
 * // Auto-detect content type
 * app.use(bodyParser());
 *
 * @example
 * // JSON only with custom limit
 * app.use(bodyParser({
 *   type: 'json',
 *   limit: 1024 * 512 // 512KB
 * }));
 *
 * @example
 * // With verification
 * app.use(bodyParser({
 *   verify: (req, res, body) => {
 *     if (body.length > 1000) {
 *       throw new Error('Body too large');
 *     }
 *   }
 * }));
 *
 * @example
 * // Multiple content types
 * app.use(bodyParser({ type: 'json' }));
 * app.use(bodyParser({ type: 'urlencoded' }));
 * app.use(bodyParser({ type: 'text' }));
 */
function bodyParser(options = {}) {
  const opts = {
    ...options,
    limit: parseLimit(options.limit),
    type: options.type || 'auto',
    encoding: options.encoding || 'utf8',
    inflate: options.inflate !== false,
    verify: options.verify,
  };

  return async (ctx, next) => {
    if (ctx.body !== null || ctx.method === 'GET' || ctx.method === 'HEAD' || !hasBody(ctx.req)) {
      return next();
    }

    const contentType = String(ctx.get('content-type') || '').toLowerCase();
    const kind = detectKind(contentType, opts.type);
    if (!kind) {
      return next();
    }

    const contentLength = Number(ctx.get('content-length'));
    const encoding = String(ctx.get('content-encoding') || 'identity').toLowerCase();
    if (encoding === 'identity' && Number.isFinite(contentLength) && contentLength > opts.limit) {
      ctx.set('Connection', 'close');
      ctx.status(413).json({ error: 'Request entity too large' });
      return undefined;
    }

    try {
      const buffer = await readBody(ctx.req, opts, encoding);

      switch (kind) {
        case 'json':
          ctx.body = parseJson(buffer.toString(opts.encoding), opts);
          break;
        case 'urlencoded':
          ctx.body = querystring.parse(buffer.toString(opts.encoding));
          break;
        case 'multipart': {
          const boundary = getBoundary(ctx.get('content-type'));
          if (!boundary) {
            throw clientError(400, 'Invalid multipart/form-data: missing boundary');
          }
          const parsed = parseMultipartData(buffer, boundary);
          ctx.body = parsed.fields;
          ctx.files = parsed.files;
          break;
        }
        case 'text':
          ctx.body = buffer.toString(opts.encoding);
          break;
        default:
          ctx.body = buffer;
      }

      if (opts.verify) {
        await opts.verify(ctx.req, ctx.res, ctx.body);
      }
    } catch (error) {
      const status = Number.isInteger(error.status) ? error.status : 400;
      if (status === 413) {
        // The rest of the upload is not read; close the connection after replying.
        ctx.set('Connection', 'close');
        ctx.status(413).json({ error: 'Request entity too large' });
      } else {
        ctx.status(status).json({
          error: status === 415 ? 'Unsupported Media Type' : 'Bad Request',
          message: error.message,
          type: error.name,
        });
      }
      return undefined;
    }

    return next();
  };
}

/**
 * Parse a body size limit ('1mb', '100kb', 2048).
 *
 * @param {number|string} [limit] - Limit
 * @returns {number} Limit in bytes
 * @private
 */
function parseLimit(limit) {
  if (limit === undefined || limit === null || limit === '') {
    return DEFAULT_LIMIT;
  }
  if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 0) {
    return limit;
  }
  const match = /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?\s*$/i.exec(String(limit));
  if (!match) {
    throw new TypeError(`Invalid body size limit: ${limit}`);
  }
  return Math.floor(parseFloat(match[1]) * SIZE_UNITS[(match[2] || 'b').toLowerCase()]);
}

/**
 * Whether the request carries a body.
 *
 * @param {http.IncomingMessage} req - Request
 * @returns {boolean}
 * @private
 */
function hasBody(req) {
  if (!req || !req.headers) {
    return false;
  }
  if (req.headers['transfer-encoding'] !== undefined) {
    return true;
  }
  const length = Number(req.headers['content-length']);
  return Number.isFinite(length) && length > 0;
}

/**
 * Decide how to parse a request.
 *
 * @param {string} contentType - Lower-cased Content-Type header
 * @param {string} type - Configured type
 * @returns {string|null} Parser kind, or null to skip
 * @private
 */
function detectKind(contentType, type) {
  const isJson = /^application\/(?:[\w.+-]+\+)?json\b/.test(contentType);
  const isUrlencoded = contentType.startsWith('application/x-www-form-urlencoded');
  const isMultipart = contentType.startsWith('multipart/form-data');
  const isText = contentType.startsWith('text/');

  if (type === 'auto') {
    if (isJson) return 'json';
    if (isUrlencoded) return 'urlencoded';
    if (isMultipart) return 'multipart';
    if (isText) return 'text';
    return null;
  }

  if (type === 'raw') {
    return 'raw';
  }

  const matches = { json: isJson, urlencoded: isUrlencoded, multipart: isMultipart, text: isText };
  if (!(type in matches)) {
    return null;
  }
  return matches[type] || contentType === '' ? type : null;
}

/**
 * Create an error carrying an HTTP status.
 *
 * @param {number} status - HTTP status
 * @param {string} message - Message
 * @returns {Error}
 * @private
 */
function clientError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/**
 * Parse JSON with depth/size limits, dropping `__proto__` keys.
 *
 * @param {string} text - JSON text
 * @param {Object} opts - Parser options
 * @returns {*} Parsed value
 * @private
 */
function parseJson(text, opts) {
  if (text.trim() === '') {
    return {};
  }
  try {
    return safeJSONParse(text, { maxDepth: 20, maxSize: opts.limit, reviver: dropProtoKeys });
  } catch (error) {
    throw clientError(
      400,
      error.message.startsWith('Invalid JSON') ? error.message : `Invalid JSON: ${error.message}`
    );
  }
}

function dropProtoKeys(key, value) {
  return key === '__proto__' ? undefined : value;
}

/**
 * Read the request body into a Buffer, enforcing the size limit on the
 * decoded bytes and decompressing gzip/deflate/br bodies when allowed.
 *
 * @param {http.IncomingMessage} req - Request
 * @param {Object} opts - Parser options
 * @param {string} encoding - Content-Encoding (lower case)
 * @returns {Promise<Buffer>}
 * @private
 */
function readBody(req, opts, encoding) {
  return new Promise((resolve, reject) => {
    if (req.readableEnded) {
      resolve(Buffer.alloc(0));
      return;
    }

    let stream = req;
    if (encoding !== 'identity') {
      if (!opts.inflate) {
        reject(clientError(415, `Content-Encoding "${encoding}" is not accepted`));
        return;
      }
      const decoders = {
        gzip: () => zlib.createGunzip(),
        'x-gzip': () => zlib.createGunzip(),
        deflate: () => zlib.createInflate(),
        br: () => zlib.createBrotliDecompress(),
      };
      if (!decoders[encoding]) {
        reject(clientError(415, `Unsupported Content-Encoding "${encoding}"`));
        return;
      }
      stream = decoders[encoding]();
      req.pipe(stream);
    }

    const chunks = [];
    let size = 0;
    let settled = false;

    const cleanup = () => {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
      req.removeListener('error', onError);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (stream !== req) {
        req.unpipe(stream);
        stream.destroy();
      }
      // Stop reading the upload; the connection is closed after the reply.
      req.pause();
      reject(error);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > opts.limit) {
        fail(clientError(413, 'Request entity too large'));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks, size));
    };
    const onError = (error) => {
      const err = error instanceof Error ? error : new Error(String(error));
      if (!err.status) {
        err.status = 400;
      }
      fail(err);
    };
    const onAborted = () => fail(clientError(400, 'Request aborted'));

    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
    req.on('aborted', onAborted);
    if (stream !== req) {
      req.on('error', onError);
    }
  });
}

/**
 * Extract the multipart boundary from a Content-Type header.
 *
 * @param {string} contentType - Content-Type header
 * @returns {string|null} Boundary
 * @private
 */
function getBoundary(contentType) {
  const match = /boundary=(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(contentType || '');
  if (!match) return null;
  const boundary = match[1] || match[2] || match[3];
  if (!boundary || boundary.length > 70) {
    return null;
  }
  return boundary;
}

/**
 * Parse multipart/form-data. Works on raw bytes so binary file contents are
 * preserved; text fields are decoded as UTF-8.
 *
 * @param {Buffer} buffer - Raw body
 * @param {string} boundary - Multipart boundary
 * @returns {{fields: Object, files: Object}} Parsed fields and files (null-prototype objects)
 * @private
 */
function parseMultipartData(buffer, boundary) {
  const fields = Object.create(null);
  const files = Object.create(null);
  const dangerousKeys = ['__proto__', 'constructor', 'prototype'];

  // latin1 maps every byte to one code unit, so string offsets equal byte offsets
  const body = buffer.toString('latin1');
  const parts = body.split(`--${boundary}`);

  for (let i = 1; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!part) continue;

    const headerEndIndex = part.indexOf('\r\n\r\n');
    if (headerEndIndex === -1) continue;

    const headerLines = part.substring(0, headerEndIndex).split('\r\n').filter(Boolean);
    // Content ends with the CRLF that precedes the next boundary
    let content = part.substring(headerEndIndex + 4);
    if (content.endsWith('\r\n')) {
      content = content.slice(0, -2);
    }

    const header = (name) => {
      const line = headerLines.find((l) => l.toLowerCase().startsWith(`${name}:`));
      return line ? line.slice(name.length + 1).trim() : null;
    };

    const contentDisposition = header('content-disposition');
    if (!contentDisposition) continue;

    const nameMatch = contentDisposition.match(/\bname="([^"]*)"/i);
    if (!nameMatch) continue;
    const name = Buffer.from(nameMatch[1], 'latin1').toString('utf8');

    if (!name || dangerousKeys.includes(name) || name.includes('__proto__')) {
      continue;
    }

    const filenameMatch = contentDisposition.match(/\bfilename="([^"]*)"/i);
    if (filenameMatch) {
      const filename = Buffer.from(filenameMatch[1], 'latin1').toString('utf8');
      const sanitizedFilename = filename
        .replace(/[/\\]/g, '') // Remove path separators
        .replace(/\.\./g, '') // Remove parent directory references
        .replace(/\0/g, '') // Remove null bytes
        .substring(0, 255);
      const data = Buffer.from(content, 'latin1');

      files[name] = {
        filename: sanitizedFilename,
        contentType: header('content-type') || 'application/octet-stream',
        size: data.length,
        data,
      };
    } else {
      fields[name] = Buffer.from(content, 'latin1').toString('utf8');
    }
  }

  return { fields, files };
}

/**
 * JSON body parser (parses application/json and +json bodies)
 *
 * @param {Object} [options] - Body parser options
 * @returns {Function} Middleware
 */
function json(options) {
  return bodyParser({ ...options, type: 'json' });
}

/**
 * URL-encoded form body parser
 *
 * @param {Object} [options] - Body parser options
 * @returns {Function} Middleware
 */
function urlencoded(options) {
  return bodyParser({ ...options, type: 'urlencoded' });
}

/**
 * Text body parser (text/* bodies)
 *
 * @param {Object} [options] - Body parser options
 * @returns {Function} Middleware
 */
function text(options) {
  return bodyParser({ ...options, type: 'text' });
}

/**
 * Raw body parser (any request body, as a Buffer)
 *
 * @param {Object} [options] - Body parser options
 * @returns {Function} Middleware
 */
function raw(options) {
  return bodyParser({ ...options, type: 'raw' });
}

module.exports = bodyParser;
module.exports.json = json;
module.exports.urlencoded = urlencoded;
module.exports.text = text;
module.exports.raw = raw;
module.exports.parseLimit = parseLimit;
