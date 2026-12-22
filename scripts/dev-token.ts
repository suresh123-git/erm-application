// Mints a local development token (AUTH_MODE=dev only). Usage:
//   npm run token:dev -- <tenantId> <idpSubject>
import { SignJWT } from 'jose';

const [tenantId, subject] = process.argv.slice(2);
const secret = process.env.AUTH_DEV_SECRET;
if (!tenantId || !subject || !secret) {
  console.error('usage: AUTH_DEV_SECRET=... npm run token:dev -- <tenantId> <idpSubject>');
  process.exit(1);
}
const token = await new SignJWT({ [process.env.TENANT_CLAIM ?? 'tid']: tenantId })
  .setProtectedHeader({ alg: 'HS256' })
  .setSubject(subject)
  .setIssuer('erm-dev')
  .setAudience(process.env.OIDC_AUDIENCE ?? 'erm-api')
  .setIssuedAt()
  .setExpirationTime('8h')
  .sign(new TextEncoder().encode(secret));
console.log(token);
