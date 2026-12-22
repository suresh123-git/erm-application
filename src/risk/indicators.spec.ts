import { describe, expect, it } from 'vitest';
import { rag } from './indicators.service.js';

describe('rag', () => {
  it('applies thresholds in the worse direction', () => {
    expect(rag('higher_is_worse', 5, 10, 4)).toBe('green');
    expect(rag('higher_is_worse', 5, 10, 5)).toBe('amber');
    expect(rag('higher_is_worse', 5, 10, 10)).toBe('red');
    expect(rag('lower_is_worse', 95, 90, 96)).toBe('green');
    expect(rag('lower_is_worse', 95, 90, 93)).toBe('amber');
    expect(rag('lower_is_worse', 95, 90, 90)).toBe('red');
  });
});
