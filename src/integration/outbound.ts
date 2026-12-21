import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** Private, loopback, link-local and other non-public ranges (IPv4 and IPv6). */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('ff');
}

export interface OutboundPolicy {
  allowHttp: boolean;
  allowPrivate: boolean;
}

/** Checks a URL before the platform calls it, to stop webhooks being used to reach internal systems (SSRF). */
export async function assertSafeUrl(raw: string, policy: OutboundPolicy): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('not a valid URL');
  }
  if (url.protocol !== 'https:' && !(policy.allowHttp && url.protocol === 'http:')) throw new Error('only https URLs are allowed');
  if (url.username || url.password) throw new Error('credentials in URLs are not allowed');
  if (!policy.allowPrivate) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
    if (!addrs.length || addrs.some(isPrivateAddress)) throw new Error('the URL resolves to a private or reserved address');
  }
  return url;
}

/**
 * POST with a hard timeout and no redirects. Returns status and at most 1 KB of the body for diagnostics.
 * (DNS is checked just before the call; pinning the resolved address is a known gap noted in ADR-024.)
 */
export async function postJson(url: string, body: string, headers: Record<string, string>, policy: OutboundPolicy, timeoutMs = 10_000) {
  await assertSafeUrl(url, policy);
  const res = await fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  const text = (await res.text()).slice(0, 1024);
  return { status: res.status, body: text };
}
