'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const { definedOptions } = require('../utils/defined-options');

const DEFAULT_MAX_AGE = 24 * 60 * 60 * 1000; // 24 hours

/** @constant {number} Largest delay setTimeout accepts (~24.8 days) */
const MAX_TIMER_DELAY = 2147483647;
// Default secret removed for security - must be provided by user

class MemoryStore extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
    this.timers = new Map();
  }

  async get(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (!entry) {
      return null;
    }
    if (entry.expires <= Date.now()) {
      await this.destroy(sessionId);
      return null;
    }
    return JSON.parse(entry.data);
  }

  async set(sessionId, session, maxAge) {
    const ttl = Number.isFinite(maxAge) && maxAge > 0 ? maxAge : DEFAULT_MAX_AGE;
    this.sessions.set(sessionId, { data: JSON.stringify(session), expires: Date.now() + ttl });
    this.scheduleExpiry(sessionId, ttl);
  }

  /**
   * Schedule removal of an expired session. Timers are unref'd so they never
   * keep the process alive, and are capped at the largest delay setTimeout
   * supports (longer sessions are re-checked when the timer fires).
   *
   * @param {string} sessionId - Session ID
   * @param {number} ttl - Time to live in milliseconds
   * @private
   */
  scheduleExpiry(sessionId, ttl) {
    if (this.timers.has(sessionId)) {
      clearTimeout(this.timers.get(sessionId));
    }
    const timer = setTimeout(
      () => {
        this.timers.delete(sessionId);
        const entry = this.sessions.get(sessionId);
        if (!entry) {
          return;
        }
        const remaining = entry.expires - Date.now();
        if (remaining > 0) {
          this.scheduleExpiry(sessionId, remaining);
        } else {
          this.destroy(sessionId);
        }
      },
      Math.min(ttl, MAX_TIMER_DELAY)
    );
    if (timer.unref) {
      timer.unref();
    }
    this.timers.set(sessionId, timer);
  }

  async destroy(sessionId) {
    this.sessions.delete(sessionId);

    if (this.timers.has(sessionId)) {
      clearTimeout(this.timers.get(sessionId));
      this.timers.delete(sessionId);
    }

    this.emit('destroy', sessionId);
  }

  async touch(sessionId, session, maxAge) {
    await this.set(sessionId, session, maxAge);
  }

  async all() {
    const sessions = {};
    const now = Date.now();
    for (const [sessionId, entry] of this.sessions) {
      if (entry.expires > now) {
        sessions[sessionId] = JSON.parse(entry.data);
      }
    }
    return sessions;
  }

  async length() {
    return this.sessions.size;
  }

  async clear() {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.sessions.clear();
    this.timers.clear();
  }
}

function session(options = {}) {
  const opts = {
    ...options,
    key: options.key || 'connect.sid',
    secret: options.secret || throwMissingSecretError(),
    store: options.store || new MemoryStore(),
    cookie: {
      path: '/',
      httpOnly: true,
      secure: false,
      maxAge: DEFAULT_MAX_AGE,
      sameSite: 'lax',
      ...definedOptions(options.cookie),
    },
    genid: options.genid || generateSessionId,
    rolling: options.rolling || false,
    resave: options.resave || false,
    saveUninitialized: options.saveUninitialized || false,
  };

  return async (ctx, next) => {
    const sessionId = getSessionId(ctx, opts);
    let session = null;
    let isNew = false;
    let finalSessionId;

    if (sessionId) {
      session = await opts.store.get(sessionId);
    }

    if (!session) {
      session = {};
      isNew = true;
      // SECURITY: Always generate new session ID for new sessions (prevents session fixation)
      finalSessionId = opts.genid();
    } else {
      // Session exists, use the sessionId from cookie
      finalSessionId = sessionId;
    }

    ctx.session = createSessionProxy(session, {
      sessionId: finalSessionId,
      isNew,
      store: opts.store,
      cookie: opts.cookie,
      key: opts.key,
      secret: opts.secret,
      rolling: opts.rolling,
      resave: opts.resave,
      saveUninitialized: opts.saveUninitialized,
      genid: opts.genid, // SECURITY: Pass genid for session regeneration
      ctx: ctx,
    });

    // Store original response methods
    const originalSend = ctx.send;
    const originalJson = ctx.json;
    ctx._sessionSaveNeeded = false;
    ctx._sessionSaved = false;

    // Persist the session before the response goes out. A store failure
    // becomes a 500 response instead of an unhandled rejection.
    const saveBeforeResponse = async () => {
      if (ctx.responded || ctx._sessionSaved) {
        return true;
      }
      ctx._sessionSaved = true;
      try {
        await saveSession(ctx, opts);
        return true;
      } catch (error) {
        if (ctx.app && typeof ctx.app.handleError === 'function') {
          await ctx.app.handleError(error, ctx);
        } else {
          originalJson.call(ctx.status(500), { status: 500, error: 'Internal Server Error' });
        }
        return false;
      }
    };

    ctx.send = async function (data) {
      if (await saveBeforeResponse()) {
        return originalSend.call(ctx, data);
      }
      return ctx;
    };

    ctx.json = async function (data) {
      if (await saveBeforeResponse()) {
        return originalJson.call(ctx, data);
      }
      return ctx;
    };

    await next();
  };
}

function getSessionId(ctx, opts) {
  const cookieValue = ctx.cookies[opts.key];

  if (!cookieValue) {
    return null;
  }

  try {
    return unsignCookie(cookieValue, opts.secret);
  } catch (error) {
    return null;
  }
}

function createSessionProxy(session, options) {
  let saveTimeout = null;
  let savePromise = null;
  let isSaving = false; // BUG FIX: Add mutex flag to prevent concurrent saves

  const debouncedSave = () => {
    // Clear any pending save timeout
    if (saveTimeout) {
      clearTimeout(saveTimeout);
    }

    // Debounce saves to prevent race conditions
    saveTimeout = setTimeout(async () => {
      // BUG FIX: Skip if already saving to prevent race conditions
      if (isSaving) {
        // Reschedule if another save is in progress
        saveTimeout = setTimeout(() => debouncedSave(), 10);
        return;
      }

      if (options.ctx && !options.ctx.responded) {
        isSaving = true; // Set mutex

        try {
          // SECURITY: Wait for any in-progress save to complete before starting new one
          if (savePromise) {
            try {
              await savePromise;
            } catch (err) {
              // Previous save failed, continue with new save
              console.error('Previous session save failed:', err);
            }
          }

          // BUG FIX: Take snapshot inside try block to ensure consistent state
          const sessionData = {};
          for (const key in session) {
            if (Object.prototype.hasOwnProperty.call(session, key)) {
              sessionData[key] = session[key];
            }
          }

          // Store the save promise to prevent concurrent saves
          savePromise = Promise.resolve(
            options.store.set(options.sessionId, sessionData, options.cookie.maxAge)
          )
            .then(() => {
              const signedId = signCookie(options.sessionId, options.secret);
              options.ctx.setCookie(options.key, signedId, options.cookie);
              savePromise = null;
            })
            .catch((err) => {
              console.error('Session save error:', err);
              savePromise = null;
              throw err; // Re-throw to allow outer handler to catch
            });

          // Await the save to ensure it completes
          await savePromise;
        } catch (err) {
          // Error already logged
        } finally {
          isSaving = false; // Always release mutex
        }
      }
    }, 10); // 10ms debounce
    if (saveTimeout.unref) {
      saveTimeout.unref();
    }
  };

  const proxy = new Proxy(session, {
    set(target, property, value) {
      if (property === 'cookie') {
        return true;
      }

      target[property] = value;
      options.modified = true;

      // Auto-save session when modified (debounced)
      debouncedSave();

      return true;
    },

    deleteProperty(target, property) {
      delete target[property];
      options.modified = true;
      debouncedSave();
      return true;
    },
  });

  Object.defineProperty(proxy, 'id', {
    get() {
      return options.sessionId;
    },
    enumerable: false,
  });

  Object.defineProperty(proxy, 'isNew', {
    get() {
      return options.isNew;
    },
    enumerable: false,
  });

  Object.defineProperty(proxy, 'cookie', {
    get() {
      return options.cookie;
    },
    set(value) {
      options.cookie = { ...options.cookie, ...value };
    },
    enumerable: false,
  });

  Object.defineProperty(proxy, 'destroy', {
    value: async function () {
      await options.store.destroy(options.sessionId);
      options.destroyed = true;
    },
    enumerable: false,
  });

  Object.defineProperty(proxy, 'regenerate', {
    value: async function () {
      await options.store.destroy(options.sessionId);
      options.sessionId = options.genid();
      options.isNew = true;
      options.modified = true;

      for (const key in session) {
        delete session[key];
      }
    },
    enumerable: false,
  });

  Object.defineProperty(proxy, 'modified', {
    get() {
      return options.modified;
    },
    set(value) {
      options.modified = value;
    },
    enumerable: false,
  });

  Object.defineProperty(proxy, 'destroyed', {
    get() {
      return options.destroyed;
    },
    enumerable: false,
  });

  Object.defineProperty(proxy, 'reload', {
    value: async function () {
      const data = await options.store.get(options.sessionId);
      if (data) {
        Object.assign(session, data);
      }
    },
    enumerable: false,
  });

  Object.defineProperty(proxy, 'save', {
    value: async function () {
      await options.store.set(options.sessionId, session, options.cookie.maxAge);
    },
    enumerable: false,
  });

  Object.defineProperty(proxy, 'touch', {
    value: async function () {
      await options.store.touch(options.sessionId, session, options.cookie.maxAge);
    },
    enumerable: false,
  });

  return proxy;
}

async function saveSession(ctx, opts) {
  const session = ctx.session;

  if (!session) {
    return;
  }

  if (ctx.responded) {
    return;
  }

  if (session.destroyed) {
    ctx.clearCookie(opts.key, { path: opts.cookie.path, domain: opts.cookie.domain });
    return;
  }

  const shouldSave =
    session.modified ||
    (opts.resave && !session.isNew) ||
    (opts.saveUninitialized && session.isNew);

  if (shouldSave) {
    const sessionData = {};
    for (const key in session) {
      if (Object.prototype.hasOwnProperty.call(session, key)) {
        sessionData[key] = session[key];
      }
    }

    await opts.store.set(session.id, sessionData, opts.cookie.maxAge);

    const signedId = signCookie(session.id, opts.secret);
    ctx.setCookie(opts.key, signedId, opts.cookie);
  } else if (opts.rolling) {
    await opts.store.touch(session.id, session, opts.cookie.maxAge);

    const signedId = signCookie(session.id, opts.secret);
    ctx.setCookie(opts.key, signedId, opts.cookie);
  }
}

function generateSessionId() {
  return crypto.randomBytes(32).toString('hex');
}

function signCookie(value, secret) {
  const signature = crypto
    .createHmac('sha256', secret)
    .update(value)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');

  return `${value}.${signature}`;
}

function unsignCookie(signedValue, secret) {
  // SECURITY: Use constant-time validation to prevent timing attacks
  // Avoid early returns that could create timing oracles

  let isValid = true;
  let value = '';
  let signature = '';

  // Check structure without early return
  const parts = signedValue.split('.');
  if (parts.length !== 2) {
    isValid = false;
  } else {
    value = parts[0];
    signature = parts[1];
  }

  // Always compute expected signature (constant-time behavior)
  let expected = '';
  try {
    expected = crypto
      .createHmac('sha256', secret)
      .update(value || '')
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=/g, '');
  } catch (error) {
    isValid = false;
  }

  // Constant-time comparison (only if lengths match)
  if (signature.length !== expected.length) {
    isValid = false;
  } else {
    try {
      if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
        isValid = false;
      }
    } catch (error) {
      isValid = false;
    }
  }

  // Single exit point to maintain constant-time behavior
  if (!isValid) {
    throw new Error('Cookie signature verification failed');
  }

  return value;
}

class FileStore extends EventEmitter {
  constructor(options = {}) {
    super();
    this.sessionPath = options.path || './sessions';
    this.ttl = options.ttl || DEFAULT_MAX_AGE;
    this.fs = require('fs');
    this.pathModule = require('path');

    this.ensureDirectory();
  }

  ensureDirectory() {
    if (!this.fs.existsSync(this.sessionPath)) {
      this.fs.mkdirSync(this.sessionPath, { recursive: true });
    }
  }

  getFilePath(sessionId) {
    // Sanitize sessionId to prevent path traversal
    if (!sessionId || typeof sessionId !== 'string') {
      throw new Error('Invalid session ID');
    }

    // Remove any path separators and special characters
    const sanitizedId = sessionId.replace(/[/\\:*?"<>|]/g, '');

    if (!sanitizedId || sanitizedId !== sessionId) {
      throw new Error('Invalid session ID format');
    }

    return this.pathModule.join(this.sessionPath, `${sanitizedId}.json`);
  }

  async get(sessionId) {
    const filePath = this.getFilePath(sessionId);

    try {
      const data = await new Promise((resolve, reject) => {
        this.fs.readFile(filePath, 'utf8', (err, data) => {
          if (err) reject(err);
          else resolve(data);
        });
      });
      const session = JSON.parse(data);

      if (session.expires && Date.now() > session.expires) {
        await this.destroy(sessionId);
        return null;
      }

      return session.data;
    } catch (error) {
      return null;
    }
  }

  async set(sessionId, session, maxAge) {
    const filePath = this.getFilePath(sessionId);
    const data = {
      data: session,
      expires: Date.now() + maxAge,
    };

    await new Promise((resolve, reject) => {
      this.fs.writeFile(filePath, JSON.stringify(data), 'utf8', (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  async destroy(sessionId) {
    const filePath = this.getFilePath(sessionId);

    try {
      await new Promise((resolve, reject) => {
        this.fs.unlink(filePath, (err) => {
          if (err && err.code !== 'ENOENT') reject(err);
          else resolve();
        });
      });
      this.emit('destroy', sessionId);
    } catch (error) {
      // File doesn't exist, ignore
    }
  }

  async touch(sessionId, session, maxAge) {
    await this.set(sessionId, session, maxAge);
  }

  async all() {
    const sessions = {};
    const files = await new Promise((resolve, reject) => {
      this.fs.readdir(this.sessionPath, (err, files) => {
        if (err) reject(err);
        else resolve(files);
      });
    });

    for (const file of files) {
      if (file.endsWith('.json')) {
        const sessionId = file.replace('.json', '');
        const session = await this.get(sessionId);
        if (session) {
          sessions[sessionId] = session;
        }
      }
    }

    return sessions;
  }

  async length() {
    const files = await new Promise((resolve, reject) => {
      this.fs.readdir(this.sessionPath, (err, files) => {
        if (err) reject(err);
        else resolve(files);
      });
    });
    return files.filter((file) => file.endsWith('.json')).length;
  }

  async clear() {
    const files = await new Promise((resolve, reject) => {
      this.fs.readdir(this.sessionPath, (err, files) => {
        if (err) reject(err);
        else resolve(files);
      });
    });

    for (const file of files) {
      if (file.endsWith('.json')) {
        await new Promise((resolve, reject) => {
          this.fs.unlink(this.pathModule.join(this.sessionPath, file), (err) => {
            if (err && err.code !== 'ENOENT') reject(err);
            else resolve();
          });
        });
      }
    }
  }
}

function throwMissingSecretError() {
  throw new Error(
    'Session secret is required for security. ' +
      'Please provide a secret in the session options: ' +
      'session({ secret: "your-secret-here" })'
  );
}

module.exports = session;
module.exports.MemoryStore = MemoryStore;
module.exports.FileStore = FileStore;
