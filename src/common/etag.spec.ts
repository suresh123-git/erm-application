import { describe, expect, it } from 'vitest';
import { requireIfMatch } from './etag.js';

describe('requireIfMatch', () => {
  it('parses strong and weak ETags', () => {
    expect(requireIfMatch('"3"')).toBe(3);
    expect(requireIfMatch('W/"12"')).toBe(12);
  });
  it('rejects a missing or malformed header', () => {
    expect(() => requireIfMatch(undefined)).toThrow(/If-Match/);
    expect(() => requireIfMatch('3')).toThrow(/ETag value/);
  });
});
