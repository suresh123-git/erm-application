// Creates a demo tenant on a running API (AUTH_MODE=dev). Usage:
//   BASE_URL=http://localhost:3000 PLATFORM_API_KEY=... AUTH_DEV_SECRET=... node dist/scripts/seed-sandbox.js [code]
import { type Call, seedSandbox } from '../sandbox/sandbox.js';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const platformKey = process.env.PLATFORM_API_KEY;
const devSecret = process.env.AUTH_DEV_SECRET;
if (!platformKey || !devSecret) {
  console.error('PLATFORM_API_KEY and AUTH_DEV_SECRET are required');
  process.exit(1);
}
const call: Call = async (method, path, o = {}) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  if (o.platformKey) headers['x-platform-key'] = o.platformKey;
  if (o.ifMatch) headers['if-match'] = o.ifMatch;
  let body: string | FormData | undefined = o.body === undefined ? undefined : JSON.stringify(o.body);
  if (o.file) {
    const form = new FormData();
    for (const [k, v] of Object.entries(o.file.fields)) form.append(k, v);
    form.append('file', new Blob([o.file.content], { type: o.file.type }), o.file.name);
    body = form;
    delete (headers as Record<string, string>)['content-type'];
  }
  const res = await fetch(new URL(path, base), { method, headers, body });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, etag: res.headers.get('etag') ?? undefined };
};
const result = await seedSandbox(call, { platformKey, devSecret, code: process.argv[2] });
console.log(JSON.stringify(result, null, 2));
console.error(`Mint a token for any user: npm run token:dev -- ${result.tenantId} <idpSubject>`);
