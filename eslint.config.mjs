import { oxogConfig } from './eslint.base.mjs';

export default [
  ...oxogConfig({ ignores: ['benchmarks/**', 'docs/**'] }),
  {
    // Spark is published as its CommonJS sources (no build step).
    files: ['src/**/*.js'],
    languageOptions: { sourceType: 'commonjs' },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      // `const crypto = require('crypto')` / `const { URL } = require('url')` bind the
      // modules under their global names on purpose; module scope does not clash.
      'no-redeclare': ['error', { builtinGlobals: false }],
    },
  },
  {
    // Repo policy kept from the 1.x config.
    rules: {
      // Control characters are matched on purpose (header/cookie injection checks)
      'no-control-regex': 'off',
      curly: ['error', 'multi-line'],
      eqeqeq: ['error', 'always'],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-throw-literal': 'error',
    },
  },
];
