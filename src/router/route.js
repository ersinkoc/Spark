'use strict';

/**
 * @fileoverview Route: the handlers registered for one path, per HTTP method
 * @since 1.0.0
 */

class Route {
  /**
   * @param {string} path - Route path pattern
   */
  constructor(path) {
    this.path = path;
    this.stack = [];
    this.methods = {};
  }

  get(...handlers) {
    handlers.forEach((handler) => this.add('GET', handler));
    return this;
  }

  post(...handlers) {
    handlers.forEach((handler) => this.add('POST', handler));
    return this;
  }

  put(...handlers) {
    handlers.forEach((handler) => this.add('PUT', handler));
    return this;
  }

  delete(...handlers) {
    handlers.forEach((handler) => this.add('DELETE', handler));
    return this;
  }

  patch(...handlers) {
    handlers.forEach((handler) => this.add('PATCH', handler));
    return this;
  }

  head(...handlers) {
    handlers.forEach((handler) => this.add('HEAD', handler));
    return this;
  }

  options(...handlers) {
    handlers.forEach((handler) => this.add('OPTIONS', handler));
    return this;
  }

  /**
   * Register handlers for every HTTP method.
   *
   * @param {...Function} handlers - Route handlers
   * @returns {Route}
   */
  all(...handlers) {
    handlers.forEach((handler) => this.add(null, handler));
    return this;
  }

  /**
   * Register a handler.
   *
   * @param {string|null} method - Upper-case HTTP method, or null for all methods
   * @param {Function} handler - Route handler
   * @returns {Route}
   */
  add(method, handler) {
    if (typeof handler !== 'function') {
      throw new Error('Handler must be a function');
    }

    if (method === null) {
      this.methods._all = true;
    } else {
      this.methods[method] = true;
    }

    this.stack.push({
      method,
      handler,
      name: handler.name || '<anonymous>',
    });
    return this;
  }

  /**
   * Whether the route has handlers for the method. HEAD falls back to GET.
   *
   * @param {string} method - HTTP method
   * @returns {boolean}
   */
  handles_method(method) {
    if (this.methods._all) {
      return true;
    }
    const name = method.toUpperCase();
    if (name === 'HEAD' && !this.methods.HEAD) {
      return Boolean(this.methods.GET);
    }
    return Boolean(this.methods[name]);
  }

  /**
   * Run the handlers registered for the request method.
   *
   * @param {Context} ctx - Request context
   * @param {Function} done - Called with an error, or to continue past this route
   * @returns {Promise<void>}
   */
  async dispatch(ctx, done) {
    const requestMethod = ctx.method.toUpperCase();
    // HEAD is answered by GET handlers unless HEAD handlers exist; Node omits
    // the body of HEAD responses.
    const method = requestMethod === 'HEAD' && !this.methods.HEAD ? 'GET' : requestMethod;
    let index = 0;

    const next = async (error) => {
      if (error) {
        return done(error);
      }

      while (index < this.stack.length) {
        const layer = this.stack[index++];
        if (layer.method !== null && layer.method !== method) {
          continue;
        }

        try {
          await layer.handler(ctx, next);
        } catch (err) {
          return done(err);
        }
        return undefined;
      }

      return done();
    };

    await next();
  }

  toString() {
    return this.path;
  }
}

module.exports = Route;
