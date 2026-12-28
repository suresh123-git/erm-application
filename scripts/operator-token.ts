// Mints a local development operator token (AUTH_MODE=dev only). Usage:
//   npm run operator:token -- <subject> [--no-mfa]
// The operator must exist: create the first one with the platform key (docs/operator-console.md).
import { SignJWT } from 'jose';

const [subject, flag] = process.argv.slice(2);
const secret = process.env.AUTH_DEV_SECRET;
if (!subject || !secret) {
  console.error('usage: AUTH_DEV_SECRET=... npm run operator:token -- <subject> [--no-mfa]');
  process.exit(1);
}
const token = await new SignJWT({ amr: flag === '--no-mfa' ? ['pwd'] : ['pwd', 'mfa'] })
  .setProtectedHeader({ alg: 'HS256' })
  .setSubject(subject)
  .setIssuer('erm-dev')
  .setAudience(process.env.OPERATOR_OIDC_AUDIENCE ?? 'erm-operator')
  .setIssuedAt()
  .setExpirationTime('8h')
  .sign(new TextEncoder().encode(secret));
console.log(token);
