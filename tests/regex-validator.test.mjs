import { describe, it, expect, vi } from 'vitest';
import { require } from './helpers.mjs';

const { RegexValidator, SafeRegexCache } = require('../src/utils/regex-validator.js');

describe('RegexValidator.isComplexPattern', () => {
  it('treats non-strings and simple patterns as safe', () => {
    expect(RegexValidator.isComplexPattern(/a/)).toBe(false);
    expect(RegexValidator.isComplexPattern('^/users/(\\d+)$')).toBe(false);
    expect(RegexValidator.isComplexPattern('(?:a)(b)\\(c')).toBe(false);
    expect(RegexValidator.isComplexPattern('abc(')).toBe(false);
  });

  it('flags long patterns, many capture groups and nested quantifiers', () => {
    expect(RegexValidator.isComplexPattern('a'.repeat(1001))).toBe(true);
    expect(RegexValidator.isComplexPattern('(a)'.repeat(11))).toBe(true);
    expect(RegexValidator.isComplexPattern('a+*')).toBe(true);
    expect(RegexValidator.isComplexPattern('a{1,2}{3}')).toBe(true);
  });

  it('flags known dangerous constructs', () => {
    expect(RegexValidator.isComplexPattern('(a+)+b')).toBe(true);
    expect(RegexValidator.isComplexPattern('(1+)+')).toBe(true);
  });
});

describe('RegexValidator.sanitizePattern', () => {
  it('passes non-strings through, truncates long patterns and caps quantifiers', () => {
    const re = /x/;
    expect(RegexValidator.sanitizePattern(re)).toBe(re);
    expect(RegexValidator.sanitizePattern('a'.repeat(1200))).toHaveLength(1000);
    expect(RegexValidator.sanitizePattern('a{500}b{5}c{200,}')).toBe('a{0,100}b{5}c{0,100}');
  });
});

describe('RegexValidator.testPerformance', () => {
  it('reports invalid patterns, matches and thrown errors', () => {
    expect(RegexValidator.testPerformance('(')).toMatchObject({ safe: false });
    const ok = RegexValidator.testPerformance('a+');
    expect(ok).toMatchObject({ safe: true, pattern: 'a+', result: true });
    expect(RegexValidator.testPerformance(/b/, 'abc').result).toBe(true);

    const throwing = /x/;
    throwing.test = () => {
      throw new Error('boom');
    };
    expect(RegexValidator.testPerformance(throwing)).toEqual({ safe: false, error: 'boom' });
  });
});

describe('SafeRegexCache', () => {
  it('caches compiled patterns and refreshes their access time', () => {
    const cache = new SafeRegexCache();
    const first = cache.get('^a$', 'i');
    expect(first.test('A')).toBe(true);
    expect(cache.get('^a$', 'i')).toBe(first);
    expect(cache.size).toBe(1);
    cache.clear();
    expect(cache.size).toBe(0);
  });

  it('rejects invalid flags and invalid patterns', () => {
    const cache = new SafeRegexCache();
    expect(() => cache.get('a', 'x')).toThrow('Invalid regex flag: "x"');
    expect(() => cache.get('(')).toThrow('Invalid regex pattern');
  });

  it('sanitizes complex patterns before compiling them', () => {
    const cache = new SafeRegexCache();
    const regex = cache.get('(a)'.repeat(11) + 'b{500}');
    expect(regex.source).toBe('(a)'.repeat(11) + 'b{0,100}');
  });

  it('rejects patterns that fail the performance check', () => {
    const cache = new SafeRegexCache();
    const spy = vi
      .spyOn(RegexValidator, 'testPerformance')
      .mockReturnValue({ safe: false, error: 'slow' });
    try {
      expect(() => cache.get('a')).toThrow('Unsafe regex pattern: slow');
    } finally {
      spy.mockRestore();
    }
  });

  it('evicts the least recently used entry when full', () => {
    let now = 1000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now++);
    try {
      const cache = new SafeRegexCache(2);
      cache.get('a');
      cache.get('b');
      cache.get('a'); // refresh a
      cache.get('c'); // evicts b
      expect([...cache.cache.keys()].sort()).toEqual(['a:', 'c:']);
    } finally {
      spy.mockRestore();
    }
  });

  it('does nothing when evicting from an empty cache', () => {
    const cache = new SafeRegexCache(0);
    cache.evictOldest();
    expect(cache.size).toBe(0);
    expect(cache.get('z').test('z')).toBe(true);
  });
});
