import { z } from 'zod';

const secret = (name: string) => z.string().min(32, `${name} must be at least 32 characters`);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log'),
    DATABASE_URL: z.string().url(),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    AUTH_MODE: z.enum(['oidc', 'dev']).default('oidc'),
    AUTH_DEV_SECRET: z.string().optional(),
    OIDC_ISSUER: z.string().optional(),
    OIDC_AUDIENCE: z.string().default('erm-api'),
    OIDC_JWKS_URI: z.string().optional(),
    TENANT_CLAIM: z.string().default('tid'),
    PLATFORM_API_KEY: secret('PLATFORM_API_KEY'),
    ANCHOR_DIR: z.string().default('./var/anchors'),
    EVIDENCE_DIR: z.string().default('./var/evidence'),
    MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(500).default(25),
    DOWNLOAD_SIGNING_SECRET: z.string().min(32).optional(),
    CORS_ORIGINS: z.string().default(''),
    SLA_SWEEP_CRON: z.string().default('*/5 * * * *'),
    ANCHOR_CRON: z.string().default('15 0 * * *'),
    // Encrypts webhook and connector secrets. Without it, integrations cannot be configured.
    INTEGRATION_SECRET_KEY: z.string().min(32).optional(),
    // Signs config transport bundles. Give every deployment that exchanges bundles the same key.
    CONFIG_TRANSPORT_KEY: z.string().min(32).optional(),
    // Outbound calls: http and private addresses are refused unless explicitly allowed (never in production).
    OUTBOUND_ALLOW_HTTP: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    OUTBOUND_ALLOW_PRIVATE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    WEBHOOK_CRON: z.string().default('* * * * *'),
    SECURITY_EVENT_RETENTION_DAYS: z.coerce.number().int().min(180).default(730),
    // Production safety (PRD). Defaults suit a single small server; tune per environment.
    INSTANCE_ID: z.string().max(100).optional(),
    JOBS_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(600_000).default(15_000),
    DB_LOCK_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(5_000),
    DB_IDLE_TX_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(30_000),
    DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
    RATE_LIMIT_IP_PER_MIN: z.coerce.number().int().min(1).default(600),
    RATE_LIMIT_USER_PER_MIN: z.coerce.number().int().min(1).default(600),
    RATE_LIMIT_TENANT_PER_MIN: z.coerce.number().int().min(1).default(6_000),
    STORAGE_QUOTA_BYTES: z.coerce.number().int().min(1).default(50 * 1024 ** 3),
    METRICS_TOKEN: z.string().min(16).optional(),
    SHUTDOWN_GRACE_MS: z.coerce.number().int().min(0).max(120_000).default(10_000),
    // Email: "log" only logs (development), "memory" keeps messages for tests, "smtp" sends through SMTP_URL
    // (works with SES, SendGrid, Microsoft 365 and Gmail SMTP endpoints).
    MAIL_TRANSPORT: z.enum(['log', 'memory', 'smtp']).default('log'),
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().default('ERM <no-reply@erm.local>'),
    // Links in emails and chat messages point here (the web app). Without it, messages carry no links.
    APP_BASE_URL: z.string().url().optional(),
    DIGEST_LOCAL_HOUR: z.coerce.number().int().min(0).max(23).default(8),
    HTTP_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(60_000),
  })
  .superRefine((c, ctx) => {
    if (c.AUTH_MODE === 'dev') {
      if (c.NODE_ENV === 'production') ctx.addIssue({ code: 'custom', message: 'AUTH_MODE=dev is not allowed in production' });
      if (!c.AUTH_DEV_SECRET || c.AUTH_DEV_SECRET.length < 32)
        ctx.addIssue({ code: 'custom', message: 'AUTH_DEV_SECRET must be at least 32 characters when AUTH_MODE=dev' });
    }
    if (c.NODE_ENV === 'production' && (c.OUTBOUND_ALLOW_HTTP || c.OUTBOUND_ALLOW_PRIVATE)) {
      ctx.addIssue({ code: 'custom', message: 'OUTBOUND_ALLOW_HTTP and OUTBOUND_ALLOW_PRIVATE are not allowed in production' });
    }
    if (c.MAIL_TRANSPORT === 'smtp' && !c.SMTP_URL) ctx.addIssue({ code: 'custom', message: 'SMTP_URL is required when MAIL_TRANSPORT=smtp' });
    if (c.NODE_ENV === 'production' && c.MAIL_TRANSPORT === 'memory') ctx.addIssue({ code: 'custom', message: 'MAIL_TRANSPORT=memory is for tests only' });
    if (c.NODE_ENV === 'production' && !c.METRICS_TOKEN) ctx.addIssue({ code: 'custom', message: 'METRICS_TOKEN is required in production' });
    if (c.AUTH_MODE === 'oidc' && !c.OIDC_ISSUER) ctx.addIssue({ code: 'custom', message: 'OIDC_ISSUER is required when AUTH_MODE=oidc' });
  });

export type AppConfig = z.infer<typeof schema>;
export const APP_CONFIG = Symbol('APP_CONFIG');

/** Settings that hold keys or passwords. They must come from the environment (.env locally, the
 * secrets manager elsewhere); the code base has no value for any of them. */
export const SECRET_SETTINGS = [
  'DATABASE_URL',
  'AUTH_DEV_SECRET',
  'PLATFORM_API_KEY',
  'DOWNLOAD_SIGNING_SECRET',
  'INTEGRATION_SECRET_KEY',
  'CONFIG_TRANSPORT_KEY',
  'METRICS_TOKEN',
  'SMTP_URL',
] as const;

// Values copied from old templates or docs. A real deployment never carries one of these.
const PLACEHOLDER = /change-?me|changeme|^(password|secret|postgres)$/i;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // A line such as `METRICS_TOKEN=` in .env means "not set", not "set to an empty string".
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const placeholders = SECRET_SETTINGS.filter((k) => {
    const v = cleaned[k];
    if (!v) return false;
    if (k === 'DATABASE_URL' || k === 'SMTP_URL') {
      try {
        return PLACEHOLDER.test(decodeURIComponent(new URL(v).password));
      } catch {
        return false;
      }
    }
    return PLACEHOLDER.test(v);
  });
  if (placeholders.length && cleaned.NODE_ENV !== 'test') {
    throw new Error(`Invalid configuration: ${placeholders.join(', ')}: placeholder value, not a real secret. Run \`npm run env:init\` or set real secrets.`);
  }
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}
