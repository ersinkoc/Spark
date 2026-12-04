'use strict';

/**
 * Copy the options whose value is not `undefined`, so an option passed
 * explicitly as `undefined` keeps its default when spread over the defaults.
 *
 * @param {Object} [options] - User options
 * @returns {Object} Options without undefined values
 */
function definedOptions(options) {
  const defined = {};
  if (options && typeof options === 'object') {
    for (const key of Object.keys(options)) {
      if (options[key] !== undefined) {
        defined[key] = options[key];
      }
    }
  }
  return defined;
}

module.exports = { definedOptions };
