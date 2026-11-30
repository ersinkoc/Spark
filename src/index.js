'use strict';

/**
 * @fileoverview Main entry point for the Spark Web Framework
 * @author Spark Framework Team
 * @since 1.0.0
 * @version 1.0.0
 */

const Application = require('./core/application');
const Router = require('./router/router');
const Context = require('./core/context');

const bodyParser = require('./middleware/body-parser');
const cors = require('./middleware/cors');
const compression = require('./middleware/compression');
const staticFiles = require('./middleware/static');
const session = require('./middleware/session');
const rateLimit = require('./middleware/rate-limit');
const security = require('./middleware/security');
const healthCheck = require('./middleware/health');
const metrics = require('./middleware/metrics');
const logger = require('./middleware/logger');

// Error handling utilities
const { asyncHandler, errorHandler, createError, errors } = require('./utils/async-handler');

// Utility classes
const ContextPool = require('./utils/context-pool');
const { RegexValidator, SafeRegexCache } = require('./utils/regex-validator');

/**
 * Spark Web Framework - A fast, secure, and modern Node.js web framework
 * 
 * Spark extends the base Application class to provide a complete web framework
 * with built-in security, middleware support, and modern development features.
 * 
 * @class Spark
 * @extends Application
 * @since 1.0.0
 * 
 * @example
 * // Basic usage
 * const { Spark } = require('@oxog/spark');
 * 
 * const app = new Spark({
 *   port: 3000,
 *   security: {
 *     cors: { origin: true },
 *     rateLimit: { max: 100, window: 60000 }
 *   }
 * });
 * 
 * app.get('/', (ctx) => {
 *   ctx.json({ message: 'Hello Spark!' });
 * });
 * 
 * app.listen();
 * 
 * @example
 * // With middleware
 * const app = new Spark();
 * 
 * app.use(bodyParser.json());
 * app.use(cors({ origin: 'https://example.com' }));
 * 
 * app.post('/api/users', (ctx) => {
 *   const userData = ctx.body;
 *   ctx.json({ success: true, data: userData });
 * });
 * 
 * app.listen(8080);
 */
class Spark extends Application {
  /**
   * Create a new Spark application instance
   * 
   * @param {Object} [options={}] - Configuration options for the application
   * @param {number} [options.port=3000] - Port number to listen on
   * @param {string} [options.host='127.0.0.1'] - Host address to bind to
   * @param {boolean} [options.cluster=false] - Enable cluster mode
   * @param {Object} [options.security] - Security configuration
   * @param {Object} [options.https] - HTTPS configuration with key and cert
   * 
   * @since 1.0.0
   * 
   * @example
   * const app = new Spark({
   *   port: 8080,
   *   host: '0.0.0.0',
   *   security: {
   *     cors: { origin: ['https://example.com'] },
   *     rateLimit: { max: 200, window: 60000 }
   *   }
   * });
   */
  constructor(options) {
    super(options);
  }
}

// Export both Spark and App for backwards compatibility
const App = Spark;

const cache = require('./middleware/cache');

/**
 * Middleware collection
 * @namespace middleware
 */
const middleware = {
  bodyParser,
  cors,
  compression,
  static: staticFiles,
  session,
  rateLimit,
  security,
  helmet: security, // Alias for security middleware
  healthCheck,
  health: healthCheck, // Alias
  metrics,
  logger,
  cache,
  compress: compression // Alias for compression
};

/**
 * Error handling utilities
 * @namespace errorHandling
 */
const errorHandling = {
  asyncHandler,
  errorHandler,
  createError,
  errors
};

/**
 * Utility classes
 * @namespace utils
 */
const utils = {
  ContextPool,
  RegexValidator,
  SafeRegexCache
};

// Exports are assigned one by one so Node's CommonJS export detection exposes
// every name to ESM `import { ... } from '@oxog/spark'`.
module.exports.Spark = Spark;
/** @deprecated Use Spark instead */
module.exports.App = App;
module.exports.Application = Application;
module.exports.Router = Router;
module.exports.Context = Context;
module.exports.middleware = middleware;
module.exports.bodyParser = bodyParser;
module.exports.cors = cors;
module.exports.compression = compression;
module.exports.static = staticFiles;
module.exports.serveStatic = staticFiles;
module.exports.session = session;
module.exports.rateLimit = rateLimit;
module.exports.security = security;
module.exports.csrf = security.csrf;
module.exports.csrfToken = security.csrfToken;
module.exports.healthCheck = healthCheck;
module.exports.metrics = metrics;
module.exports.logger = logger;
module.exports.cache = cache;
module.exports.errorHandling = errorHandling;
module.exports.asyncHandler = asyncHandler;
module.exports.createError = createError;
module.exports.errors = errors;
module.exports.utils = utils;
module.exports.version = require('../package.json').version;

/**
 * Default export for ES6 compatibility
 * @type {Object}
 */
module.exports.default = module.exports;
