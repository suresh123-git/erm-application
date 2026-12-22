import { describe, expect, it } from 'vitest';
import { ProblemFilter } from './problem.filter.js';

function render(err: unknown) {
  const out: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } = { headers: {} };
  const res = {
    status(s: number) { out.status = s; return this; },
    type() { return this; },
    json(b: Record<string, unknown>) { out.body = b; return this; },
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; },
    getHeader(k: string) { return out.headers[k.toLowerCase()]; },
  };
  const host = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ originalUrl: '/v1/x' }) }) };
  new ProblemFilter().catch(err, host as never);
  return out;
}

describe('ProblemFilter database mapping', () => {
  it.each([
    ['57014', 503, 'timeout'],
    ['55P03', 409, 'busy'],
    ['40P01', 409, 'busy'],
    ['POOL_TIMEOUT', 503, 'overloaded'],
    ['22021', 400, 'invalid_input'],
    ['23505', 409, 'duplicate'],
  ])('maps %s to %i %s', (code, status, name) => {
    const r = render(Object.assign(new Error('x'), { code }));
    expect(r.status).toBe(status);
    expect(r.body?.code).toBe(name);
    if (status === 503) expect(r.headers['retry-after']).toBe('5');
  });

  it('never leaks internals of unknown errors', () => {
    const r = render(new Error('relation "secret_table" does not exist'));
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('secret_table');
  });
});
