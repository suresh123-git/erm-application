import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createH2 } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../common/config.js';
import { pushPreferenceFor } from '../notifications/templates.js';
import { LivePushSender } from './push.js';

const pem = (type: 'rsa' | 'ec') =>
  (type === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' })).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

describe('FCM HTTP v1', () => {
  it('signs a service-account assertion, sends the message, and recognises a dead token', async () => {
    const seen: { path: string; body: string; auth?: string }[] = [];
    const srv = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ path: req.url!, body, auth: req.headers.authorization });
        if (req.url === '/token') return res.end(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }));
        const token = JSON.parse(body).message.token as string;
        if (token === 'gone') {
          res.statusCode = 404;
          return res.end(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }));
        }
        res.end(JSON.stringify({ name: 'projects/p/messages/1' }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const cfg = { FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'erm-demo', client_email: 'push@erm-demo.iam.gserviceaccount.com', private_key: pem('rsa') }), FCM_API_BASE: base, FCM_TOKEN_URL: `${base}/token` } as unknown as AppConfig;
    try {
      const sender = new LivePushSender(cfg);
      const msg = { platform: 'android' as const, token: 'abc', title: 'ERM', body: 'You have a new update.', data: { notificationId: 'n1' } };
      expect(await sender.send(msg)).toEqual({ outcome: 'delivered' });
      expect(await sender.send({ ...msg, token: 'gone' })).toMatchObject({ outcome: 'token_invalid' });
      const assertion = new URLSearchParams(seen[0]!.body).get('assertion')!;
      expect(decodeJwt(assertion)).toMatchObject({ iss: 'push@erm-demo.iam.gserviceaccount.com', aud: `${base}/token`, scope: 'https://www.googleapis.com/auth/firebase.messaging' });
      expect(seen[1]).toMatchObject({ path: '/v1/projects/erm-demo/messages:send', auth: 'Bearer ya29.test' });
      // The access token is reused, not requested for every message.
      expect(seen.filter((s) => s.path === '/token')).toHaveLength(1);
    } finally {
      srv.close();
    }
  });
});

describe('APNs', () => {
  it('sends over HTTP/2 with an ES256 provider token and recognises an unregistered device', async () => {
    const seen: Record<string, string | string[] | undefined>[] = [];
    const srv = createH2();
    srv.on('stream', (stream, headers) => {
      seen.push(headers);
      const unregistered = String(headers[':path']).endsWith('f'.repeat(64));
      stream.respond({ ':status': unregistered ? 410 : 200 });
      stream.end(unregistered ? JSON.stringify({ reason: 'Unregistered' }) : '');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const cfg = { APNS_KEY_P8: pem('ec'), APNS_KEY_ID: 'ABC123DEFG', APNS_TEAM_ID: 'TEAM123456', APNS_BUNDLE_ID: 'in.example.erm', APNS_HOST: `http://127.0.0.1:${(srv.address() as AddressInfo).port}` } as unknown as AppConfig;
    try {
      const sender = new LivePushSender(cfg);
      const msg = { platform: 'ios' as const, token: 'a'.repeat(64), title: 'ERM', body: 'You have a new update.', data: {} };
      expect(await sender.send(msg)).toEqual({ outcome: 'delivered' });
      expect(await sender.send({ ...msg, token: 'f'.repeat(64) })).toEqual({ outcome: 'token_invalid', detail: 'Unregistered' });
      expect(await sender.send({ ...msg, token: 'not-hex' })).toMatchObject({ outcome: 'token_invalid' });
      expect(seen[0]).toMatchObject({ ':path': `/3/device/${'a'.repeat(64)}`, 'apns-topic': 'in.example.erm', 'apns-push-type': 'alert' });
      const jwt = String(seen[0]!.authorization).replace(/^bearer /, '');
      expect(decodeProtectedHeader(jwt)).toMatchObject({ alg: 'ES256', kid: 'ABC123DEFG' });
      expect(decodeJwt(jwt).iss).toBe('TEAM123456');
    } finally {
      srv.close();
    }
  });
});

describe('push preferences', () => {
  it('sends urgent notifications by default and follows the most specific choice', () => {
    expect(pushPreferenceFor([], 'delegation.started')).toBe(true);
    expect(pushPreferenceFor([], 'esg.data_requested')).toBe(false);
    expect(pushPreferenceFor([{ templateCode: 'esg.*', push: 'on' }], 'esg.data_requested')).toBe(true);
    expect(pushPreferenceFor([{ templateCode: '*', push: 'off' }, { templateCode: 'delegation.started', push: 'on' }], 'delegation.started')).toBe(true);
    expect(pushPreferenceFor([{ templateCode: '*', push: 'off' }], 'tenant.key_unavailable')).toBe(false);
    // A row that only sets email does not decide push.
    expect(pushPreferenceFor([{ templateCode: '*', push: null }], 'delegation.started')).toBe(true);
  });
});
