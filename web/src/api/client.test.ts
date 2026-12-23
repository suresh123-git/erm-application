import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from '../test/helpers';
import { api, data, query } from './client';
import { ApiProblem } from './problem';
import { serviceState } from './service-state';

const problem = (status: number, code: string, detail = 'x', headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ code, detail, requestId: 'req-1' }), { status, headers: { 'content-type': 'application/problem+json', ...headers } });

afterEach(() => {
  serviceState.clear();
  vi.useRealTimers();
});

describe('API client conventions', () => {
  it('sends the bearer token', async () => {
    const { calls } = mockApi({ '/v1/me': { ok: 1 } });
    await api.GET('/v1/me');
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer test-token');
  });

  it('returns the last ETag as If-Match on PATCH', async () => {
    const { calls } = mockApi({
      'GET /v1/risks/r1': () => new Response('{"id":"r1"}', { headers: { 'content-type': 'application/json', etag: 'W/"3"' } }),
      'PATCH /v1/risks/r1': { id: 'r1' },
    });
    await api.GET('/v1/risks/{id}', { params: { path: { id: 'r1' } } });
    await api.PATCH('/v1/risks/{id}', { params: { path: { id: 'r1' } }, body: { title: 'New title' } as never });
    expect(calls[1]!.headers.get('if-match')).toBe('W/"3"');
  });

  it('adds an Idempotency-Key to every POST', async () => {
    const { calls } = mockApi({ 'POST /v1/risks': { id: 'r2' } });
    await api.POST('/v1/risks', { body: {} as never });
    expect(calls[0]!.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('turns problem details into ApiProblem with field errors', async () => {
    mockApi({
      'POST /v1/risks': () =>
        new Response(JSON.stringify({ code: 'validation_failed', detail: 'Check the fields', errors: [{ path: 'body.title', message: 'Too short' }] }), {
          status: 400,
          headers: { 'content-type': 'application/problem+json' },
        }),
    });
    const err = await api.POST('/v1/risks', { body: {} as never }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiProblem);
    expect((err as ApiProblem).code).toBe('validation_failed');
    expect((err as ApiProblem).fieldErrors()).toEqual({ title: 'Too short' });
  });

  it('retries a busy GET and clears the banner once it works', async () => {
    let n = 0;
    mockApi({ '/v1/me': () => (++n === 1 ? problem(503, 'overloaded', 'busy', { 'retry-after': '1' }) : { ok: true }) });
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const p = api.GET('/v1/me');
    await vi.advanceTimersByTimeAsync(1100);
    expect(data<{ ok: boolean }>(await p).ok).toBe(true);
    expect(n).toBe(2);
    expect(serviceState.get()).toBeNull();
  });

  it('does not retry a 503 that retrying cannot fix', async () => {
    let n = 0;
    mockApi({ '/v1/documents/d/download-url': () => (n++, problem(503, 'tenant_key_unavailable')) });
    await api.GET('/v1/documents/{id}/download-url', { params: { path: { id: 'd' } } }).catch(() => {});
    expect(n).toBe(1);
    expect(serviceState.get()?.state).toBe('key_unavailable');
  });

  it('raises the moving banner while a workspace moves', async () => {
    mockApi({ '/v1/me': problem(503, 'tenant_moving') });
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const p = api.GET('/v1/me').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await p).toBeInstanceOf(ApiProblem);
    expect(serviceState.get()?.state).toBe('moving');
  });

  it('passes undocumented query parameters through, dropping blanks', async () => {
    const { calls } = mockApi({ '/v1/reports/heatmap': {} });
    await api.GET('/v1/reports/heatmap', { params: query({ scoreType: 'residual', orgUnitId: undefined, categoryId: '' }) });
    expect(new URL(calls[0]!.url).search).toBe('?scoreType=residual');
  });

  it('calls the unauthorized handler on 401', async () => {
    mockApi({ '/v1/me': problem(401, 'unauthorized') });
    const { configureAuth } = await import('./client');
    const onUnauth = vi.fn();
    configureAuth(async () => 'old', onUnauth);
    await api.GET('/v1/me').catch(() => {});
    expect(onUnauth).toHaveBeenCalled();
  });
});
