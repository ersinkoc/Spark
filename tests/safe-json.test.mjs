import { describe, it, expect } from 'vitest';
import { require } from './helpers.mjs';

const { safeJSONParse, safeJSONStringify } = require('../src/utils/safe-json.js');

describe('safeJSONParse', () => {
  it('rejects non-strings and oversized payloads', () => {
    expect(() => safeJSONParse({})).toThrow('JSON input must be a string');
    expect(() => safeJSONParse('"abcdef"', { maxSize: 3 })).toThrow('JSON payload too large');
  });

  it('ignores brackets inside strings, including escaped quotes', () => {
    expect(safeJSONParse('{"a":"[[[\\"{{"}', { maxDepth: 1 })).toEqual({ a: '[[["{{' });
    expect(() => safeJSONParse('[[[1]]]', { maxDepth: 2 })).toThrow(
      'exceeds maximum allowed depth 2'
    );
  });

  it('applies a reviver and wraps syntax errors', () => {
    expect(safeJSONParse('{"n":1}', { reviver: (k, v) => (k === 'n' ? v + 1 : v) })).toEqual({
      n: 2,
    });
    expect(() => safeJSONParse('{oops')).toThrow('Invalid JSON');
  });
});

describe('safeJSONStringify', () => {
  it('stringifies within the limit and rejects oversized output', () => {
    expect(safeJSONStringify({ a: 1 })).toBe('{"a":1}');
    expect(() => safeJSONStringify({ a: 'x'.repeat(10) }, { maxSize: 5 })).toThrow(
      'JSON output too large'
    );
  });

  it('reports circular structures and rethrows other errors', () => {
    const circular = {};
    circular.self = circular;
    expect(() => safeJSONStringify(circular)).toThrow('Cannot stringify circular JSON structure');
    expect(() => safeJSONStringify({ n: 1n })).toThrow(TypeError);
    const silent = {
      toJSON() {
        throw Object.assign(new Error(''), { message: '' });
      },
    };
    expect(() => safeJSONStringify(silent)).toThrow();
  });
});
