import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from './schema';
import { ApiProblem, toProblem } from './problem';
import { serviceState } from './service-state';

/**
 * The typed API client (UFN-05), generated from contracts/openapi.v1.json with `npm run api:types`.
 * It applies the handover conventions in one place so screens never repeat them:
 * bearer token, If-Match from the last ETag, Idempotency-Key on POST, retry on busy, problem details as ApiProblem.
 */

type TokenSource = () => Promise<string | null>;
let getToken: TokenSource = async () => null;
let onUnauthorized: () => void = () => {};

export function configureAuth(tokens: TokenSource, unauthorized: () => void) {
  getToken = tokens;
  onUnauthorized = unauthorized;
}

// ETags of records the user has loaded, keyed by path (e.g. /v1/risks/<id>). PATCH and DELETE send them back.
const etags = new Map<string, string>();
export const etagFor = (path: string) => etags.get(path);
export const forgetEtag = (path: string) => etags.delete(path);

const SAFE_TO_RETRY = new Set(['overloaded', 'timeout', 'rate_limited', 'tenant_moving']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fetch with two retries on busy answers. POSTs are retried only with their Idempotency-Key, so the server replays instead of repeating. */
export async function retryingFetch(input: Request, attempts = 3): Promise<Response> {
  for (let n = 1; ; n++) {
    let res: Response;
    try {
      res = await fetch(input.clone());
    } catch (err) {
      serviceState.raise(navigator.onLine === false ? 'offline' : 'maintenance');
      throw err;
    }
    if (res.ok) return res;
    const retryable = res.status === 429 || res.status === 503;
    const replayable = input.method === 'GET' || input.headers.has('Idempotency-Key');
    if (!retryable || !replayable || n >= attempts) return res;
    const code = (await toProblem(res)).code;
    if (res.status === 503 && !SAFE_TO_RETRY.has(code)) return res;
    const wait = Math.min(Number(res.headers.get('retry-after')) || 2, 8) * 1000;
    await sleep(wait);
  }
}

const conventions: Middleware = {
  async onRequest({ request }) {
    const token = await getToken();
    if (token) request.headers.set('Authorization', `Bearer ${token}`);
    request.headers.set('Accept', 'application/json, application/problem+json');
    const path = new URL(request.url).pathname;
    if ((request.method === 'PATCH' || request.method === 'PUT' || request.method === 'DELETE') && !request.headers.has('If-Match')) {
      const tag = etags.get(path);
      if (tag) request.headers.set('If-Match', tag);
    }
    if (request.method === 'POST' && !request.headers.has('Idempotency-Key')) request.headers.set('Idempotency-Key', crypto.randomUUID());
    // Never answer from the browser's HTTP cache: an ETag tracks a record's version, but derived fields
    // (a control's operating status, a risk's scores) change without it, and a 304 would show stale data.
    return new Request(request, { cache: 'no-store' });
  },
  async onResponse({ request, response }) {
    const path = new URL(request.url).pathname;
    const tag = response.headers.get('etag');
    if (tag && response.ok) etags.set(path, tag);
    if (response.ok) {
      serviceState.clearTransient();
      return response;
    }
    const problem = await toProblem(response);
    serviceState.fromResponse(response.status, problem.body.code, problem.retryAfter);
    if (response.status === 401) onUnauthorized();
    throw problem;
  },
};

export const api = createClient<paths>({ baseUrl: window.location.origin, fetch: retryingFetch });
api.use(conventions);

/**
 * Most operations in the contract don't yet describe their responses or query parameters (they are validated by zod on the server).
 * Screens declare the shape they rely on (see models.ts) and pass queries through here, in one visible place.
 * Tracked as a backend contract follow-up; when the spec gains them, these casts become unnecessary.
 */
export const query = (q: Record<string, string | number | boolean | undefined | null>) =>
  ({ query: Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== '')) }) as never;

export function data<T>(r: { data?: unknown; error?: unknown }): T {
  if (r.error) throw r.error instanceof ApiProblem ? r.error : new Error(String(r.error));
  return r.data as T;
}

/** If-Match for a record whose version came from a list (lists don't send ETags; detail GETs do and are tracked automatically). */
export const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` });

/**
 * For the few calls the typed client can't express well: multipart uploads and binary previews.
 * Same conventions: bearer token, Idempotency-Key on POST, problem details thrown as ApiProblem.
 */
export async function rawFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = await getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if ((init.method ?? 'GET') === 'POST' && !headers.has('Idempotency-Key')) headers.set('Idempotency-Key', crypto.randomUUID());
  const res = await retryingFetch(new Request(new URL(path, window.location.origin), { cache: 'no-store', ...init, headers }));
  if (res.ok) {
    serviceState.clearTransient();
    return res;
  }
  const problem = await toProblem(res);
  serviceState.fromResponse(res.status, problem.body.code, problem.retryAfter);
  if (res.status === 401) onUnauthorized();
  throw problem;
}
