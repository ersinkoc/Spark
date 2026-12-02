'use strict';

/**
 * @fileoverview Static file serving middleware for Spark Framework
 * @since 1.0.0
 */

const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const crypto = require('crypto');

const stat = promisify(fs.stat);

// SECURITY: File operation timeout to prevent hanging on slow/malicious filesystems
const FILE_OPERATION_TIMEOUT = 5000; // 5 seconds

/**
 * Reject a promise that does not settle in time.
 *
 * @param {Promise} promise - Promise to wrap
 * @param {number} [timeout] - Timeout in milliseconds
 * @returns {Promise}
 * @private
 */
function withTimeout(promise, timeout = FILE_OPERATION_TIMEOUT) {
  let timeoutId;

  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('File operation timeout')), timeout);
  });

  return Promise.race([promise.finally(() => clearTimeout(timeoutId)), timeoutPromise]);
}

const DEFAULT_MAX_AGE = 0;
const DEFAULT_INDEX = ['index.html'];

/**
 * Create a static file serving middleware.
 *
 * Files are streamed (with backpressure) rather than buffered in memory.
 * Requests that try to leave `root` (`..`, encoded `%2e%2e%2f`, null bytes)
 * never reach the filesystem. Any path segment starting with a dot (for
 * example `/.git/config` or `/.env`) is treated according to `dotfiles`.
 *
 * @param {string} root - Directory to serve
 * @param {Object} [options={}] - Options
 * @param {number} [options.maxAge=0] - Cache-Control max-age in seconds
 * @param {string|string[]} [options.index=['index.html']] - Directory index files (false to disable)
 * @param {string} [options.dotfiles='ignore'] - 'ignore' (404), 'deny' (403) or 'allow'
 * @param {boolean} [options.hidden=false] - Legacy alias for `dotfiles: 'allow'`
 * @param {boolean} [options.etag=true] - Send ETag and honour If-None-Match
 * @param {boolean} [options.lastModified=true] - Send Last-Modified and honour If-Modified-Since
 * @param {string[]} [options.extensions=[]] - Extensions to try when the file is missing
 * @param {boolean} [options.fallthrough=true] - Call next() instead of replying 404/403 for missing or rejected paths
 * @param {boolean} [options.redirect=true] - Redirect directories to a trailing slash
 * @param {Function} [options.setHeaders] - Called as setHeaders(ctx, fileName, stats)
 * @returns {Function} Middleware
 *
 * @example
 * app.use(staticFiles('./public', { maxAge: 3600 }));
 */
function staticFiles(root, options = {}) {
  const opts = {
    ...options,
    root: path.resolve(root),
    maxAge: options.maxAge || DEFAULT_MAX_AGE,
    index: options.index === false ? [] : [].concat(options.index || DEFAULT_INDEX),
    dotfiles: options.hidden ? 'allow' : options.dotfiles || 'ignore',
    etag: options.etag !== false,
    lastModified: options.lastModified !== false,
    extensions: options.extensions || [],
    fallthrough: options.fallthrough !== false,
    redirect: options.redirect !== false,
    setHeaders: options.setHeaders,
  };

  const rootWithSep = opts.root.endsWith(path.sep) ? opts.root : opts.root + path.sep;

  const notFound = (ctx, next) => {
    if (opts.fallthrough) {
      return next();
    }
    return ctx.status(404).json({ error: 'Not Found' });
  };

  const forbidden = (ctx, next) => {
    if (opts.fallthrough) {
      return next();
    }
    return ctx.status(403).json({ error: 'Forbidden' });
  };

  return async (ctx, next) => {
    if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
      return next();
    }

    let pathname;
    try {
      pathname = decodeURIComponent(ctx.path);
    } catch (e) {
      return ctx.status(400).json({ error: 'Invalid URL encoding' });
    }

    // A second decoding pass only serves to detect double-encoded traversal
    // (%252e%252e%252f); the file is looked up with the single-decoded path.
    let doubleDecoded = pathname;
    try {
      doubleDecoded = decodeURIComponent(pathname);
    } catch (e) {
      // not double-encoded
    }

    if (isTraversal(pathname) || isTraversal(doubleDecoded)) {
      return forbidden(ctx, next);
    }

    const relativePath = path.normalize(pathname).replace(/^[/\\]+/, '');
    const filePath = path.join(opts.root, relativePath);

    // Ensure the resolved path is within the root directory
    if (filePath !== opts.root && !filePath.startsWith(rootWithSep)) {
      return forbidden(ctx, next);
    }

    // Dot segments anywhere in the path (/.git/config, /.env, /a/.ssh/key)
    if (opts.dotfiles !== 'allow' && hasDotSegment(relativePath)) {
      if (opts.dotfiles === 'deny') {
        return ctx.status(403).json({ error: 'Forbidden' });
      }
      return notFound(ctx, next);
    }

    let stats;
    try {
      stats = await withTimeout(stat(filePath));
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        return tryExtensions(ctx, filePath, opts, () => notFound(ctx, next));
      }
      if (opts.fallthrough) {
        return next();
      }
      return ctx.status(500).json({ error: 'Internal Server Error' });
    }

    if (stats.isDirectory()) {
      return handleDirectory(ctx, filePath, opts, () => notFound(ctx, next));
    }

    if (stats.isFile()) {
      return sendFile(ctx, filePath, stats, opts);
    }

    return notFound(ctx, next);
  };
}

/**
 * Whether a decoded path tries to escape the root.
 *
 * @param {string} pathname - Decoded request path
 * @returns {boolean}
 * @private
 */
function isTraversal(pathname) {
  return pathname.includes('\0') || pathname.split(/[/\\]/).some((segment) => segment === '..');
}

/**
 * Whether any segment of a relative path starts with a dot.
 *
 * @param {string} relativePath - Path relative to the root
 * @returns {boolean}
 * @private
 */
function hasDotSegment(relativePath) {
  return relativePath
    .split(/[/\\]/)
    .some((segment) => segment.length > 1 && segment.startsWith('.'));
}

async function handleDirectory(ctx, dirPath, opts, notFound) {
  if (opts.redirect && !ctx.path.endsWith('/')) {
    const base = ctx.mountpath ? `${ctx.mountpath}${ctx.path}` : ctx.path;
    return ctx.redirect(`${base}/`);
  }

  for (const indexFile of opts.index) {
    const indexPath = path.join(dirPath, indexFile);
    try {
      const stats = await withTimeout(stat(indexPath));
      if (stats.isFile()) {
        return sendFile(ctx, indexPath, stats, opts);
      }
    } catch (error) {
      continue;
    }
  }

  return notFound();
}

async function tryExtensions(ctx, filePath, opts, notFound) {
  for (const ext of opts.extensions) {
    const extPath = filePath + (ext.startsWith('.') ? ext : `.${ext}`);
    try {
      const stats = await withTimeout(stat(extPath));
      if (stats.isFile()) {
        return sendFile(ctx, extPath, stats, opts);
      }
    } catch (error) {
      continue;
    }
  }

  return notFound();
}

/**
 * Whether the client's cached copy is still valid.
 *
 * @private
 */
function isNotModified(ctx, etag, stats, opts) {
  const ifNoneMatch = ctx.get('if-none-match');
  if (ifNoneMatch && opts.etag) {
    const tags = ifNoneMatch.split(',').map((tag) => tag.trim().replace(/^W\//, ''));
    return tags.includes('*') || tags.includes(etag);
  }

  const ifModifiedSince = ctx.get('if-modified-since');
  if (ifModifiedSince && opts.lastModified) {
    const since = Date.parse(ifModifiedSince);
    return !Number.isNaN(since) && Math.floor(stats.mtime.getTime() / 1000) * 1000 <= since;
  }

  return false;
}

async function sendFile(ctx, filePath, stats, opts) {
  const contentType = getContentType(filePath);
  ctx.set('Content-Type', contentType);
  ctx.set('Accept-Ranges', 'bytes');

  if (opts.lastModified) {
    ctx.set('Last-Modified', stats.mtime.toUTCString());
  }

  const etag = generateETag(stats);
  if (opts.etag) {
    ctx.set('ETag', etag);
  }

  if (opts.maxAge) {
    ctx.set('Cache-Control', `public, max-age=${opts.maxAge}`);
  }

  if (opts.setHeaders) {
    try {
      opts.setHeaders(ctx, path.basename(filePath), stats);
    } catch (error) {
      console.error('Error in setHeaders callback:', error.message);
    }
  }

  if (isNotModified(ctx, etag, stats, opts)) {
    ctx.removeHeader('Content-Type');
    return ctx.status(304).end();
  }

  let start = 0;
  let end = stats.size - 1;

  const rangeHeader = ctx.get('range');
  if (rangeHeader) {
    const ranges = parseRange(stats.size, rangeHeader);
    if (ranges === null || ranges.length > 1) {
      // Not a byte range we understand, or several ranges (multipart/byteranges
      // is not supported): send the whole file
      ctx.status(200);
    } else if (ranges.length === 0) {
      ctx.set('Content-Range', `bytes */${stats.size}`);
      return ctx.status(416).json({ error: 'Range Not Satisfiable' });
    } else {
      start = ranges[0].start;
      end = ranges[0].end;
      ctx.set('Content-Range', `bytes ${start}-${end}/${stats.size}`);
      ctx.status(206);
    }
  } else {
    ctx.status(200);
  }

  const length = stats.size === 0 ? 0 : end - start + 1;
  ctx.set('Content-Length', length);

  if (ctx.method === 'HEAD' || length === 0) {
    return ctx.end();
  }

  return ctx.stream(fs.createReadStream(filePath, { start, end }));
}

/**
 * Parse a Range header.
 *
 * @param {number} size - File size
 * @param {string} rangeHeader - Range header value
 * @returns {Array<{start: number, end: number}>|null} Satisfiable ranges, or
 *   null when the header is not a byte range
 * @private
 */
function parseRange(size, rangeHeader) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) {
    return null;
  }

  const ranges = [];
  const parts = rangeHeader.slice(6).split(',');

  for (const part of parts) {
    const match = /^\s*(\d*)\s*-\s*(\d*)\s*$/.exec(part);
    if (!match || (match[1] === '' && match[2] === '')) {
      continue;
    }

    if (match[1] === '') {
      // Suffix range: last N bytes
      const suffix = parseInt(match[2], 10);
      if (suffix > 0 && size > 0) {
        ranges.push({ start: Math.max(0, size - suffix), end: size - 1 });
      }
      continue;
    }

    const start = parseInt(match[1], 10);
    const end = match[2] === '' ? size - 1 : Math.min(parseInt(match[2], 10), size - 1);
    if (start <= end && start < size) {
      ranges.push({ start, end });
    }
  }

  return ranges;
}

function getContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();

  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.xml': 'application/xml',
    '.zip': 'application/zip',
    '.tar': 'application/x-tar',
    '.gz': 'application/gzip',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.wasm': 'application/wasm',
  };

  return mimeTypes[ext] || 'application/octet-stream';
}

function generateETag(stats) {
  const hash = crypto.createHash('sha256');
  hash.update(stats.size.toString());
  hash.update(stats.mtime.getTime().toString());
  return `"${hash.digest('hex').substring(0, 32)}"`;
}

/**
 * Alias of staticFiles
 *
 * @param {string} root - Directory to serve
 * @param {Object} [options] - Options
 * @returns {Function} Middleware
 */
function serveStatic(root, options) {
  return staticFiles(root, options);
}

module.exports = staticFiles;
module.exports.serveStatic = serveStatic;
