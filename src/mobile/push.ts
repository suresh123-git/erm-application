import { connect, constants as h2 } from 'node:http2';
import { importPKCS8, SignJWT } from 'jose';
import type { AppConfig } from '../common/config.js';

export interface PushMessage {
  platform: 'ios' | 'android';
  token: string;
  title: string;
  body: string;
  /** Ids only: the app fetches the content over the API after the user unlocks it. */
  data: Record<string, string>;
}
/** delivered, token_invalid (the device uninstalled the app: stop sending), or failed (retry). */
export type PushOutcome = { outcome: 'delivered' } | { outcome: 'token_invalid'; detail: string } | { outcome: 'failed'; detail: string };

export interface PushSender {
  send(m: PushMessage): Promise<PushOutcome>;
}
export const PUSH_SENDER = Symbol('PUSH_SENDER');

/** Tests: keeps messages; tokens starting "invalid" behave like an uninstalled app. */
export class StubPushSender implements PushSender {
  readonly sent: PushMessage[] = [];
  async send(m: PushMessage): Promise<PushOutcome> {
    if (m.token.startsWith('invalid')) return { outcome: 'token_invalid', detail: 'UNREGISTERED' };
    this.sent.push(m);
    return { outcome: 'delivered' };
  }
}

interface ServiceAccount { project_id: string; client_email: string; private_key: string; token_uri?: string }

/**
 * Firebase Cloud Messaging (HTTP v1) for Android, and APNs (token-based, HTTP/2) for iOS. Credentials
 * come from the secrets manager: FCM_SERVICE_ACCOUNT_JSON and APNS_KEY_P8. Neither is in the code.
 */
export class LivePushSender implements PushSender {
  private fcmToken: { value: string; until: number } | null = null;
  private apnsJwt: { value: string; at: number } | null = null;
  private readonly sa: ServiceAccount | null;

  constructor(private readonly cfg: AppConfig) {
    this.sa = cfg.FCM_SERVICE_ACCOUNT_JSON ? (JSON.parse(cfg.FCM_SERVICE_ACCOUNT_JSON) as ServiceAccount) : null;
  }

  send(m: PushMessage): Promise<PushOutcome> {
    return m.platform === 'android' ? this.fcm(m) : this.apns(m);
  }

  private async googleToken(): Promise<string> {
    if (this.fcmToken && Date.now() < this.fcmToken.until) return this.fcmToken.value;
    const sa = this.sa!;
    const key = await importPKCS8(sa.private_key, 'RS256');
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(sa.client_email)
      .setSubject(sa.client_email)
      .setAudience(this.cfg.FCM_TOKEN_URL)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(key);
    const res = await fetch(this.cfg.FCM_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`FCM token request failed: HTTP ${res.status}`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.fcmToken = { value: j.access_token, until: Date.now() + (j.expires_in - 120) * 1000 };
    return j.access_token;
  }

  private async fcm(m: PushMessage): Promise<PushOutcome> {
    if (!this.sa) return { outcome: 'failed', detail: 'FCM is not configured' };
    try {
      const res = await fetch(`${this.cfg.FCM_API_BASE}/v1/projects/${encodeURIComponent(this.sa.project_id)}/messages:send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${await this.googleToken()}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message: { token: m.token, notification: { title: m.title, body: m.body }, data: m.data, android: { priority: 'high' } } }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return { outcome: 'delivered' };
      const text = await res.text();
      // Google's documented signals that a token will never work again.
      if (res.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(text)) return { outcome: 'token_invalid', detail: `HTTP ${res.status}` };
      if (res.status === 400 && /INVALID_ARGUMENT/.test(text) && /token/i.test(text)) return { outcome: 'token_invalid', detail: 'invalid token' };
      if (res.status === 401) this.fcmToken = null;
      return { outcome: 'failed', detail: `HTTP ${res.status}` };
    } catch (e) {
      return { outcome: 'failed', detail: (e as Error).message.slice(0, 200) };
    }
  }

  private async providerToken(): Promise<string> {
    // Apple accepts a provider token for up to an hour and rejects refreshing it more than every 20 minutes.
    if (this.apnsJwt && Date.now() - this.apnsJwt.at < 40 * 60_000) return this.apnsJwt.value;
    const key = await importPKCS8(this.cfg.APNS_KEY_P8!, 'ES256');
    const value = await new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: this.cfg.APNS_KEY_ID! }).setIssuer(this.cfg.APNS_TEAM_ID!).setIssuedAt().sign(key);
    this.apnsJwt = { value, at: Date.now() };
    return value;
  }

  private async apns(m: PushMessage): Promise<PushOutcome> {
    if (!this.cfg.APNS_KEY_P8) return { outcome: 'failed', detail: 'APNs is not configured' };
    if (!/^[0-9a-fA-F]{64,200}$/.test(m.token)) return { outcome: 'token_invalid', detail: 'malformed device token' };
    const token = await this.providerToken();
    return new Promise<PushOutcome>((resolve) => {
      const client = connect(this.cfg.APNS_HOST);
      const done = (o: PushOutcome) => {
        client.close();
        resolve(o);
      };
      client.on('error', (e) => done({ outcome: 'failed', detail: e.message.slice(0, 200) }));
      client.setTimeout(10_000, () => done({ outcome: 'failed', detail: 'APNs timeout' }));
      const req = client.request({
        [h2.HTTP2_HEADER_METHOD]: 'POST',
        [h2.HTTP2_HEADER_PATH]: `/3/device/${m.token}`,
        authorization: `bearer ${token}`,
        'apns-topic': this.cfg.APNS_BUNDLE_ID!,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json',
      });
      let status = 0;
      let body = '';
      req.on('response', (hdr) => (status = Number(hdr[h2.HTTP2_HEADER_STATUS])));
      req.setEncoding('utf8');
      req.on('data', (c: string) => (body += c));
      req.on('end', () => {
        if (status === 200) return done({ outcome: 'delivered' });
        const reason = (() => {
          try {
            return (JSON.parse(body) as { reason?: string }).reason ?? '';
          } catch {
            return '';
          }
        })();
        if (status === 410 || ['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'].includes(reason)) return done({ outcome: 'token_invalid', detail: reason || `HTTP ${status}` });
        if (status === 403 && reason === 'ExpiredProviderToken') this.apnsJwt = null;
        done({ outcome: 'failed', detail: reason || `HTTP ${status}` });
      });
      req.on('error', (e) => done({ outcome: 'failed', detail: e.message.slice(0, 200) }));
      req.end(JSON.stringify({ aps: { alert: { title: m.title, body: m.body }, sound: 'default' }, ...m.data }));
    });
  }
}

export const pushSenderFactory = (c: AppConfig): PushSender | null => (c.PUSH_PROVIDER === 'live' ? new LivePushSender(c) : c.PUSH_PROVIDER === 'stub' ? new StubPushSender() : null);
