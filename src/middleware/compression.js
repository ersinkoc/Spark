'use strict';

const zlib = require('zlib');
const { appendVary } = require('./cors');
const { promisify } = require('util');

const gzip = promisify(zlib.gzip);
const deflate = promisify(zlib.deflate);
const brotliCompress = promisify(zlib.brotliCompress);

const DEFAULT_THRESHOLD = 1024;
const DEFAULT_LEVEL = 6;

function compression(options = {}) {
  const opts = {
    ...options,
    threshold: options.threshold !== undefined ? options.threshold : DEFAULT_THRESHOLD,
    level: options.level || DEFAULT_LEVEL,
    chunkSize: options.chunkSize || 16 * 1024,
    windowBits: options.windowBits || 15,
    memLevel: options.memLevel || 8,
    strategy: options.strategy || zlib.constants.Z_DEFAULT_STRATEGY,
    filter: options.filter || shouldCompress,
    // Encodings this middleware may produce, in order of preference
    encodings:
      options.encodings || (options.algorithm ? [options.algorithm] : ['br', 'gzip', 'deflate']),
  };

  return async (ctx, next) => {
    const originalSend = ctx.send;

    ctx.send = function (body) {
      return compressResponse.call(this, body, opts, originalSend);
    };

    await next();
  };
}

async function compressResponse(body, opts, originalSend) {
  if (this.headersSent || this.responded) {
    return originalSend.call(this, body);
  }

  if (
    body === null ||
    body === undefined ||
    this.getHeader('content-encoding') ||
    this.method === 'HEAD' ||
    this.statusCode === 204 ||
    this.statusCode === 304
  ) {
    return originalSend.call(this, body);
  }

  const shouldCompress = opts.filter(this, body);
  if (!shouldCompress) {
    return originalSend.call(this, body);
  }

  // The response depends on Accept-Encoding whether or not it is compressed
  appendVary(this, 'Accept-Encoding');

  const acceptEncoding = this.get('accept-encoding') || '';
  const encoding = getPreferredEncoding(acceptEncoding, opts.encodings);

  if (!encoding) {
    return originalSend.call(this, body);
  }

  const bodyBuffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));

  if (bodyBuffer.length < opts.threshold) {
    return originalSend.call(this, body);
  }

  try {
    const compressed = await compressBuffer(bodyBuffer, encoding, opts);

    this.set('Content-Encoding', encoding);
    this.set('Content-Length', compressed.length);

    return originalSend.call(this, compressed);
  } catch (error) {
    return originalSend.call(this, body);
  }
}

function shouldCompress(ctx, _body) {
  // The response Content-Type (not the request's) decides compressibility
  const contentType = ctx.getHeader('content-type');

  if (!contentType) {
    return false;
  }

  const compressibleTypes = [
    'text/',
    'application/json',
    'application/javascript',
    'application/xml',
    'application/rss+xml',
    'application/atom+xml',
    'image/svg+xml',
  ];

  return compressibleTypes.some((type) => contentType.includes(type));
}

function getPreferredEncoding(acceptEncoding, allowed = ['br', 'gzip', 'deflate']) {
  const encodings = parseAcceptEncoding(acceptEncoding);

  for (const name of allowed) {
    if (encodings[name] && encodings[name].q > 0) {
      return name;
    }
  }

  return null;
}

function parseAcceptEncoding(acceptEncoding) {
  const encodings = {};

  if (!acceptEncoding) {
    return encodings;
  }

  acceptEncoding.split(',').forEach((encoding) => {
    const parts = encoding.trim().split(';');
    const name = parts[0].trim();

    let q = 1;
    if (parts[1]) {
      const qMatch = parts[1].match(/q=([0-9.]+)/);
      if (qMatch) {
        q = parseFloat(qMatch[1]);
      }
    }

    encodings[name] = { q };
  });

  return encodings;
}

async function compressBuffer(buffer, encoding, opts) {
  const options = {
    level: opts.level,
    chunkSize: opts.chunkSize,
    windowBits: opts.windowBits,
    memLevel: opts.memLevel,
    strategy: opts.strategy,
  };

  switch (encoding) {
    case 'br':
      return await brotliCompress(buffer, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: opts.level,
        },
      });
    case 'gzip':
      return await gzip(buffer, options);
    case 'deflate':
      return await deflate(buffer, options);
    default:
      throw new Error(`Unsupported encoding: ${encoding}`);
  }
}

function gzipCompression(options) {
  return compression({ ...options, encodings: ['gzip'] });
}

function deflateCompression(options) {
  return compression({ ...options, encodings: ['deflate'] });
}

function brotliCompression(options) {
  return compression({ ...options, encodings: ['br'] });
}

module.exports = compression;
module.exports.gzip = gzipCompression;
module.exports.deflate = deflateCompression;
module.exports.brotli = brotliCompression;
