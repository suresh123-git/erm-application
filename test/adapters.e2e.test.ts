import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer as createHttp, type Server } from 'node:http';
import { createServer as createTcp, type AddressInfo, type Server as TcpServer } from 'node:net';
import { CreateBucketCommand, GetObjectCommand, HeadObjectCommand, PutBucketVersioningCommand, PutObjectCommand, DeleteObjectCommand, S3Client, ListObjectVersionsCommand } from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AnchorService } from '../src/audit/anchor.service.js';
import { activeRisk, newTenant, riskWorld, startApp, token, type RiskWorld, type TestApp } from './helpers.js';
import { testIdp } from './saml-idp.js';

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
const freePort = () => new Promise<number>((r) => { const s = createTcp().listen(0, () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
const hasMoto = spawnSync('moto_server', ['--help'], { stdio: 'ignore' }).status === 0;
const hasSoffice = spawnSync(process.env.SOFFICE_BIN ?? 'soffice', ['--version'], { stdio: 'ignore' }).status === 0;

const upload = (t: TestApp, w: RiskWorld, riskId: string, data: Buffer, filename: string, contentType: string) =>
  t.http.post('/v1/documents').set(w.ten.auth(w.owner.token)).field('objectType', 'RISK').field('objectId', riskId).field('title', filename).attach('file', data, { filename, contentType });

// ---------------------------------------------------------------------------------------------
describe.skipIf(!hasMoto)('S3 storage and write-once anchors (EVD-01, AUD-02)', () => {
  let moto: ChildProcess;
  let t: TestApp;
  let s3: S3Client;
  let endpoint: string;
  beforeAll(async () => {
    const port = await freePort();
    moto = spawn('moto_server', ['-p', String(port)], { stdio: 'ignore' });
    endpoint = `http://127.0.0.1:${port}`;
    // Throwaway credentials for the local S3 emulator; generated, never real.
    process.env.AWS_ACCESS_KEY_ID = randomBytes(10).toString('hex');
    process.env.AWS_SECRET_ACCESS_KEY = randomBytes(20).toString('hex');
    for (let i = 0; i < 50; i++) {
      try {
        await fetch(endpoint);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    s3 = new S3Client({ region: 'ap-south-1', endpoint, forcePathStyle: true });
    const region = { CreateBucketConfiguration: { LocationConstraint: 'ap-south-1' as const } };
    await s3.send(new CreateBucketCommand({ Bucket: 'erm-evidence-test', ...region }));
    await s3.send(new PutBucketVersioningCommand({ Bucket: 'erm-evidence-test', VersioningConfiguration: { Status: 'Enabled' } }));
    await s3.send(new CreateBucketCommand({ Bucket: 'erm-anchors-test', ObjectLockEnabledForBucket: true, ...region }));
    t = await startApp({ STORAGE_DRIVER: 's3', S3_ENDPOINT: endpoint, S3_FORCE_PATH_STYLE: 'true', EVIDENCE_BUCKET: 'erm-evidence-test', ANCHOR_BUCKET: 'erm-anchors-test', ANCHOR_RETENTION_DAYS: '1' });
  }, 60_000);
  afterAll(async () => {
    await t?.close();
    moto?.kill();
  });

  it('stores evidence in S3 with a checksum, never overwrites, and catches tampering', async () => {
    const w = await riskWorld(t, 's3e');
    const risk = await activeRisk(t, w, 'Vendor access');
    const doc = await upload(t, w, risk.id, Buffer.from('Access review signed off.'), 'review.txt', 'text/plain').expect(201);
    const key = `${w.ten.tenantId}/${doc.body.id}/v1`;
    const head = await s3.send(new HeadObjectCommand({ Bucket: 'erm-evidence-test', Key: key, ChecksumMode: 'ENABLED' }));
    expect(head.ChecksumSHA256).toBeTruthy();
    const url = (await t.http.get(`/v1/documents/${doc.body.id}/download-url`).set(w.ten.auth(w.owner.token)).expect(200)).body.url;
    const got = await t.http.get(new URL(url, 'http://x').pathname).expect(200);
    expect(got.text).toBe('Access review signed off.');

    // Someone with bucket access swaps the file: the hash check refuses to serve it.
    await s3.send(new PutObjectCommand({ Bucket: 'erm-evidence-test', Key: key, Body: 'Access review NOT signed off.' }));
    await t.http.get(new URL(url, 'http://x').pathname).expect(500);
  });

  it('writes anchors under Object Lock that nobody can delete, and detects a rewritten anchor', async () => {
    const ten = await newTenant(t, 's3a');
    const anchors = t.app.get(AnchorService);
    expect(await anchors.anchorTenant(ten.tenantId, '2026-12-01')).toBe(true);
    const key = `${ten.tenantId}/2026-12-01.json`;
    const head = await s3.send(new HeadObjectCommand({ Bucket: 'erm-anchors-test', Key: key }));
    expect(head.ObjectLockMode).toBe('COMPLIANCE');
    const versions = await s3.send(new ListObjectVersionsCommand({ Bucket: 'erm-anchors-test', Prefix: key }));
    await expect(s3.send(new DeleteObjectCommand({ Bucket: 'erm-anchors-test', Key: key, VersionId: versions.Versions![0]!.VersionId }))).rejects.toThrow();
    await expect(s3.send(new PutObjectCommand({ Bucket: 'erm-anchors-test', Key: key, Body: '{}', IfNoneMatch: '*' }))).rejects.toThrow();

    const ok = await t.http.post('/v1/audit/anchors/verify').set(ten.auth()).expect(200);
    expect(ok.body).toMatchObject({ ok: true, checked: 1 });
    // An insider with database access rewrites the anchor row; the write-once copy disagrees.
    // (The append-only trigger stops this, so the insider first disables it, as a database owner could.)
    const c = await t.owner.connect();
    try {
      await c.query('BEGIN');
      await c.query('ALTER TABLE ledger_anchor DISABLE TRIGGER ledger_anchor_append_only');
      await c.query("UPDATE ledger_anchor SET chain_head_hash = repeat('0', 64) WHERE tenant_id = $1", [ten.tenantId]);
      await c.query('ALTER TABLE ledger_anchor ENABLE TRIGGER ledger_anchor_append_only');
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const bad = await t.http.post('/v1/audit/anchors/verify').set(ten.auth()).expect(200);
    expect(bad.body).toMatchObject({ ok: false, results: [{ result: 'mismatch' }] });
    const ev = await t.owner.query("SELECT count(*)::int AS n FROM security_event WHERE tenant_id = $1 AND event_type = 'audit.chain_broken'", [ten.tenantId]);
    expect(ev.rows[0].n).toBe(1);
    const stored = await s3.send(new GetObjectCommand({ Bucket: 'erm-anchors-test', Key: key }));
    expect(JSON.parse(await stored.Body!.transformToString()).chainHeadHash).not.toBe('0'.repeat(64));
  });
});

// ---------------------------------------------------------------------------------------------
describe('ClamAV scanning (EVD-01)', () => {
  let clamd: TcpServer;
  let port: number;
  let t: TestApp;
  let w: RiskWorld;
  let riskId: string;
  beforeAll(async () => {
    // A stand-in clamd that speaks the real INSTREAM protocol.
    clamd = createTcp((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('data', (c) => {
        buf = Buffer.concat([buf, c]);
        const cmd = buf.indexOf(0);
        if (cmd < 0) return;
        if (buf.subarray(0, cmd).toString() === 'zPING') return void sock.end('PONG\0');
        let i = cmd + 1;
        const data: Buffer[] = [];
        while (i + 4 <= buf.length) {
          const len = buf.readUInt32BE(i);
          if (len === 0) {
            const all = Buffer.concat(data).toString('latin1');
            return void sock.end(all.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') ? 'stream: Win.Test.EICAR_HDB-1 FOUND\0' : 'stream: OK\0');
          }
          if (i + 4 + len > buf.length) return;
          data.push(buf.subarray(i + 4, i + 4 + len));
          i += 4 + len;
        }
      });
    });
    await new Promise<void>((r) => clamd.listen(0, '127.0.0.1', r));
    port = (clamd.address() as AddressInfo).port;
    t = await startApp({ SCANNER: 'clamav', CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(port), CLAMAV_TIMEOUT_MS: '2000' });
    w = await riskWorld(t, 'clam');
    riskId = (await activeRisk(t, w, 'Scanned evidence')).id;
  });
  afterAll(async () => {
    clamd.close();
    await t.close();
  });

  it('marks clean files as scanned and blocks malware', async () => {
    const big = Buffer.alloc(300 * 1024, 'a'); // several INSTREAM chunks
    const ok = await upload(t, w, riskId, big, 'log.txt', 'text/plain').expect(201);
    const doc = await t.http.get(`/v1/documents/${ok.body.id}`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(doc.body.versions[0].scanStatus).toBe('clean');
    const bad = await upload(t, w, riskId, Buffer.from(EICAR), 'eicar.txt', 'text/plain').expect(422);
    expect(bad.body.code).toBe('malware_detected');
  });

  it('refuses uploads while the scanner is down instead of storing them unscanned', async () => {
    const down = await startApp({ SCANNER: 'clamav', CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(await freePort()), CLAMAV_TIMEOUT_MS: '1000' });
    try {
      const res = await upload(down, w, riskId, Buffer.from('fine'), 'a.txt', 'text/plain').expect(503);
      expect(res.body.code).toBe('scanner_unavailable');
    } finally {
      await down.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('Previews (EVD-04)', () => {
  let gotenberg: Server;
  let calls = 0;
  let t: TestApp;
  let w: RiskWorld;
  let riskId: string;
  beforeAll(async () => {
    gotenberg = createHttp((req, res) => {
      calls++;
      let n = 0;
      req.on('data', (c) => (n += c.length));
      req.on('end', () => {
        if (req.url !== '/forms/libreoffice/convert' || !String(req.headers['content-type']).startsWith('multipart/form-data') || n === 0) return void res.writeHead(400).end();
        res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF-1.7\n% converted\n%%EOF');
      });
    });
    await new Promise<void>((r) => gotenberg.listen(0, '127.0.0.1', r));
    t = await startApp({ PREVIEW_DRIVER: 'gotenberg', GOTENBERG_URL: `http://127.0.0.1:${(gotenberg.address() as AddressInfo).port}` });
    w = await riskWorld(t, 'prev');
    riskId = (await activeRisk(t, w, 'Previewed evidence')).id;
  });
  afterAll(async () => {
    gotenberg.close();
    await t.close();
  });

  const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  it('converts Office files once, serves them sandboxed, and respects visibility', async () => {
    const up = await upload(t, w, riskId, Buffer.from('PK fake docx'), 'policy.docx', docx).expect(201);
    calls = 0;
    const p1 = await t.http.get(`/v1/documents/${up.body.id}/preview`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(p1.headers['content-type']).toBe('application/pdf');
    expect(p1.headers['content-security-policy']).toContain('sandbox');
    expect(p1.headers['content-disposition']).toBe('inline');
    await t.http.get(`/v1/documents/${up.body.id}/preview`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(calls).toBe(1); // cached next to the original
    const other = await newTenant(t, 'prev2');
    await t.http.get(`/v1/documents/${up.body.id}/preview`).set(other.auth()).expect(404);
  });

  it('shows text as plain text, never as HTML', async () => {
    const up = await upload(t, w, riskId, Buffer.from('<script>alert(1)</script>'), 'notes.txt', 'text/plain').expect(201);
    const p = await t.http.get(`/v1/documents/${up.body.id}/preview`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(p.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(p.headers['x-content-type-options']).toBe('nosniff');
  });

  it.skipIf(!hasSoffice)('converts a real Word document with local LibreOffice', async () => {
    const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'erm-docx-'));
    writeFileSync(join(dir, 'p.txt'), 'Information security policy, version 3.');
    spawnSync(process.env.SOFFICE_BIN ?? 'soffice', ['--headless', `-env:UserInstallation=file://${dir}/profile`, '--convert-to', 'docx:MS Word 2007 XML', '--outdir', dir, join(dir, 'p.txt')], { timeout: 120_000 });
    const local = await startApp({ PREVIEW_DRIVER: 'soffice' });
    try {
      const up = await upload(local, w, riskId, readFileSync(join(dir, 'p.docx')), 'p.docx', docx).expect(201);
      const p = await local.http.get(`/v1/documents/${up.body.id}/preview`).set(w.ten.auth(w.owner.token)).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
      expect((p.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    } finally {
      await local.close();
    }
  }, 180_000);
});

// ---------------------------------------------------------------------------------------------
describe('SAML sign-in and the MFA requirement (IAM-01)', () => {
  let t: TestApp;
  const session = randomBytes(32).toString('base64url');
  beforeAll(async () => {
    t = await startApp({ SESSION_SIGNING_SECRET: session, APP_BASE_URL: 'https://app.erm.test', PUBLIC_API_URL: 'https://api.erm.test' });
  });
  afterAll(async () => {
    await t.close();
  });

  it('signs a user in from a signed assertion, once, and refuses forgeries', async () => {
    const ten = await newTenant(t, 'saml');
    const code = (await t.owner.query('SELECT code FROM tenant WHERE id = $1', [ten.tenantId])).rows[0].code;
    const idp = await testIdp();
    await t.http.put('/v1/tenant/saml').set(ten.auth()).send({ idpEntityId: idp.entityId, ssoUrl: 'https://test-idp.example/sso', idpCerts: [idp.cert] }).expect(200);
    await t.http.put('/v1/tenant/saml').set(ten.auth()).send({ idpEntityId: idp.entityId, ssoUrl: 'https://test-idp.example/sso', idpCerts: ['not a cert'] }).expect(400);
    const md = await t.http.get(`/v1/auth/saml/${code}/metadata`).expect(200);
    expect(md.text).toContain(`entityID="https://api.erm.test/v1/auth/saml/${code}"`);
    const subject = (await t.owner.query('SELECT idp_subject FROM app_user WHERE id = $1', [ten.adminUserId])).rows[0].idp_subject;
    const base = `https://api.erm.test/v1/auth/saml/${code}`;

    const start = async (returnTo?: string) => {
      const r = await t.http.get(`/v1/auth/saml/${code}/login`).query(returnTo ? { returnTo } : {}).expect(302);
      expect(r.headers.location!).toMatch(/^https:\/\/test-idp\.example\/sso\?SAMLRequest=/);
      return idp.requestIdFrom(r.headers.location!);
    };

    // Good assertion: a session token the rest of the API accepts.
    const id1 = await start('https://app.erm.test/after-login');
    const good = idp.response({ inResponseTo: id1, acs: `${base}/acs`, audience: base, nameId: subject });
    const r1 = await t.http.post(`/v1/auth/saml/${code}/acs`).type('form').send({ SAMLResponse: good, RelayState: 'https://app.erm.test/after-login' }).expect(303);
    const tokenOut = /#token=([^&]+)/.exec(r1.headers.location!)![1]!;
    expect(r1.headers.location!.startsWith('https://app.erm.test/after-login#token=')).toBe(true);
    await t.http.get('/v1/me').set({ authorization: `Bearer ${decodeURIComponent(tokenOut)}` }).expect(200);

    // Replay of the same response, an open redirect, a forged signature, an unknown request, a stranger.
    await t.http.post(`/v1/auth/saml/${code}/acs`).type('form').send({ SAMLResponse: good }).expect(401);
    const id2 = await start('https://evil.example/steal');
    const r2 = await t.http.post(`/v1/auth/saml/${code}/acs`).type('form').send({ SAMLResponse: idp.response({ inResponseTo: id2, acs: `${base}/acs`, audience: base, nameId: subject }), RelayState: 'https://evil.example/steal' }).expect(200);
    expect(r2.body.token).toBeTruthy(); // no redirect to a foreign site
    const id3 = await start();
    await t.http.post(`/v1/auth/saml/${code}/acs`).type('form').send({ SAMLResponse: idp.response({ inResponseTo: id3, acs: `${base}/acs`, audience: base, nameId: subject, key: await idp.otherKey() }) }).expect(401);
    await t.http.post(`/v1/auth/saml/${code}/acs`).type('form').send({ SAMLResponse: idp.response({ inResponseTo: '_never-issued', acs: `${base}/acs`, audience: base, nameId: subject }) }).expect(401);
    const id4 = await start();
    await t.http.post(`/v1/auth/saml/${code}/acs`).type('form').send({ SAMLResponse: idp.response({ inResponseTo: id4, acs: `${base}/acs`, audience: 'https://other-sp.example', nameId: subject }) }).expect(401);
    const id5 = await start();
    await t.http.post(`/v1/auth/saml/${code}/acs`).type('form').send({ SAMLResponse: idp.response({ inResponseTo: id5, acs: `${base}/acs`, audience: base, nameId: 'stranger@example.test' }) }).expect(403);
    const rejected = await t.owner.query("SELECT count(*)::int AS n FROM security_event WHERE tenant_id = $1 AND event_type = 'auth.saml_rejected'", [ten.tenantId]);
    expect(rejected.rows[0].n).toBeGreaterThanOrEqual(5);
  });

  it('requires MFA when the tenant says so, without locking the administrator out', async () => {
    const ten = await newTenant(t, 'mfa');
    const subject = (await t.owner.query('SELECT idp_subject FROM app_user WHERE id = $1', [ten.adminUserId])).rows[0].idp_subject;
    const res = await t.http.put('/v1/tenant/security').set(ten.auth()).send({ requireMfa: true }).expect(409);
    expect(res.body.code).toBe('mfa_not_proven');

    const { SignJWT } = await import('jose');
    const { env } = await import('./env.js');
    const withAmr = (amr: string[], acr?: string) =>
      new SignJWT({ tid: ten.tenantId, amr, ...(acr ? { acr } : {}) }).setProtectedHeader({ alg: 'HS256' }).setSubject(subject).setIssuer('erm-dev').setAudience('erm-api').setIssuedAt().setExpirationTime('10m').sign(new TextEncoder().encode(env.devSecret));
    const mfaToken = await withAmr(['pwd', 'mfa']);
    await t.http.put('/v1/tenant/security').set({ authorization: `Bearer ${mfaToken}` }).send({ requireMfa: true, mfaAcrValues: ['c1'] }).expect(200);

    const noMfa = await t.http.get('/v1/me').set({ authorization: `Bearer ${await token(ten.tenantId, subject)}` }).expect(401);
    expect(noMfa.body.code).toBe('mfa_required');
    await t.http.get('/v1/me').set({ authorization: `Bearer ${mfaToken}` }).expect(200);
    await t.http.get('/v1/me').set({ authorization: `Bearer ${await withAmr(['pwd'], 'c1')}` }).expect(200);
    const ev = await t.owner.query("SELECT count(*)::int AS n FROM security_event WHERE tenant_id = $1 AND event_type = 'auth.mfa_required'", [ten.tenantId]);
    expect(ev.rows[0].n).toBe(1);

    // A SAML session counts as MFA only when the IdP said so.
    const idp = await testIdp();
    await t.http.put('/v1/tenant/saml').set({ authorization: `Bearer ${mfaToken}` }).send({ idpEntityId: idp.entityId, ssoUrl: 'https://test-idp.example/sso', idpCerts: [idp.cert] }).expect(200);
    const code = (await t.owner.query('SELECT code FROM tenant WHERE id = $1', [ten.tenantId])).rows[0].code;
    const base = `https://api.erm.test/v1/auth/saml/${code}`;
    const login = async (context?: string, attributes?: Record<string, string>) => {
      const r = await t.http.get(`/v1/auth/saml/${code}/login`).expect(302);
      const out = await t.http.post(`/v1/auth/saml/${code}/acs`).type('form').send({ SAMLResponse: idp.response({ inResponseTo: idp.requestIdFrom(r.headers.location!), acs: `${base}/acs`, audience: base, nameId: subject, context, attributes }) }).expect(200);
      return out.body;
    };
    const pwd = await login();
    expect(pwd.mfa).toBe(false);
    await t.http.get('/v1/me').set({ authorization: `Bearer ${pwd.token}` }).expect(401);
    const otp = await login('urn:oasis:names:tc:SAML:2.0:ac:classes:TimeSyncToken');
    expect(otp.mfa).toBe(true);
    await t.http.get('/v1/me').set({ authorization: `Bearer ${otp.token}` }).expect(200);
    const entra = await login(undefined, { 'http://schemas.microsoft.com/claims/authnmethodsreferences': 'http://schemas.microsoft.com/claims/multipleauthn' });
    expect(entra.mfa).toBe(true);
  });
});
