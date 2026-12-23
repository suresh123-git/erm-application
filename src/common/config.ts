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
    // Storage (EVD-01, AUD-02). "file" is for development; production uses S3.
    STORAGE_DRIVER: z.enum(['file', 's3']).default('file'),
    S3_REGION: z.string().default('ap-south-1'),
    // Only for S3-compatible stores such as MinIO; leave unset on AWS.
    S3_ENDPOINT: z.string().url().optional(),
    S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    EVIDENCE_BUCKET: z.string().min(3).max(63).optional(),
    // Must be created with Object Lock enabled.
    ANCHOR_BUCKET: z.string().min(3).max(63).optional(),
    ANCHOR_RETENTION_DAYS: z.coerce.number().int().min(1).max(36_500).default(2_557),
    // Malware scanning. "eicar" only blocks the test signature (development); production uses ClamAV.
    SCANNER: z.enum(['eicar', 'clamav']).default('eicar'),
    CLAMAV_HOST: z.string().optional(),
    CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
    CLAMAV_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
    // Document previews (EVD-04): Office files converted to PDF. Gotenberg isolates the conversion in its own container.
    PREVIEW_DRIVER: z.enum(['off', 'soffice', 'gotenberg']).default('off'),
    GOTENBERG_URL: z.string().url().optional(),
    SOFFICE_BIN: z.string().default('soffice'),
    PREVIEW_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(60_000),
    // Sessions the API issues after a SAML sign-in (IAM-01).
    SESSION_SIGNING_SECRET: z.string().min(32).optional(),
    // The API's public address, used in SAML metadata (behind a proxy the request host may differ).
    PUBLIC_API_URL: z.string().url().optional(),
    SESSION_TTL_MINUTES: z.coerce.number().int().min(5).max(1_440).default(480),
    DOWNLOAD_SIGNING_SECRET: z.string().min(32).optional(),
    CORS_ORIGINS: z.string().default(''),
    // The web app (ULV-04). When set, the API also serves this folder (the web build) from the same origin.
    WEB_DIST_DIR: z.string().optional(),
    WEB_OIDC_CLIENT_ID: z.string().default('erm-web'),
    WEB_OIDC_SCOPE: z.string().default('openid profile email'),
    WEB_PRODUCT_NAME: z.string().default('Meridian'),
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
    // AI assistance (B9). "off" disables it everywhere; "stub" is a deterministic local model for
    // development and tests; "bedrock" calls Amazon Bedrock in AI_BEDROCK_REGION.
    AI_PROVIDER: z.enum(['off', 'stub', 'bedrock']).default('off'),
    AI_BEDROCK_REGION: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/).default('ap-south-1'),
    // Regions model calls may be served from. India only by default: with Bedrock, use the India
    // inference profiles (model ids starting "in.") or in-region model ids, never global ones.
    AI_ALLOWED_REGIONS: z.string().default('ap-south-1,ap-south-2'),
    AI_MODEL_STANDARD: z.string().max(200).optional(),
    AI_MODEL_FAST: z.string().max(200).optional(),
    AI_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(60_000),
    AI_LOG_RETENTION_DAYS: z.coerce.number().int().min(30).max(3_650).default(365),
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
    if (c.AI_PROVIDER === 'bedrock') {
      if (!c.AI_MODEL_STANDARD || !c.AI_MODEL_FAST) ctx.addIssue({ code: 'custom', message: 'AI_MODEL_STANDARD and AI_MODEL_FAST are required when AI_PROVIDER=bedrock' });
      const problem = residencyProblem(c.AI_BEDROCK_REGION, [c.AI_MODEL_STANDARD, c.AI_MODEL_FAST], c.AI_ALLOWED_REGIONS);
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    }
    if (c.NODE_ENV === 'production' && c.AI_PROVIDER === 'stub') ctx.addIssue({ code: 'custom', message: 'AI_PROVIDER=stub is for development and tests only' });
    if (c.MAIL_TRANSPORT === 'smtp' && !c.SMTP_URL) ctx.addIssue({ code: 'custom', message: 'SMTP_URL is required when MAIL_TRANSPORT=smtp' });
    if (c.NODE_ENV === 'production' && c.MAIL_TRANSPORT === 'memory') ctx.addIssue({ code: 'custom', message: 'MAIL_TRANSPORT=memory is for tests only' });
    if (c.NODE_ENV === 'production' && !c.METRICS_TOKEN) ctx.addIssue({ code: 'custom', message: 'METRICS_TOKEN is required in production' });
    if (c.STORAGE_DRIVER === 's3' && (!c.EVIDENCE_BUCKET || !c.ANCHOR_BUCKET)) ctx.addIssue({ code: 'custom', message: 'EVIDENCE_BUCKET and ANCHOR_BUCKET are required when STORAGE_DRIVER=s3' });
    if (c.SCANNER === 'clamav' && !c.CLAMAV_HOST) ctx.addIssue({ code: 'custom', message: 'CLAMAV_HOST is required when SCANNER=clamav' });
    if (c.PREVIEW_DRIVER === 'gotenberg' && !c.GOTENBERG_URL) ctx.addIssue({ code: 'custom', message: 'GOTENBERG_URL is required when PREVIEW_DRIVER=gotenberg' });
    if (c.NODE_ENV === 'production') {
      if (c.STORAGE_DRIVER !== 's3') ctx.addIssue({ code: 'custom', message: 'STORAGE_DRIVER=s3 is required in production (write-once anchors and encrypted evidence)' });
      if (c.SCANNER !== 'clamav') ctx.addIssue({ code: 'custom', message: 'SCANNER=clamav is required in production' });
      if (c.PREVIEW_DRIVER === 'soffice') ctx.addIssue({ code: 'custom', message: 'PREVIEW_DRIVER=soffice is for development; use gotenberg in production' });
    }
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
  'SESSION_SIGNING_SECRET',
  'METRICS_TOKEN',
  'SMTP_URL',
] as const;

// Values copied from old templates or docs. A real deployment never carries one of these.
const PLACEHOLDER = /change-?me|changeme|^(password|secret|postgres)$/i;

/**
 * Data residency for model calls. The call's region must be allowed, and a Bedrock model id must
 * not be a cross-region profile that can route outside it: "in." (India: Mumbai and Hyderabad
 * only) is accepted when only Indian regions are allowed; "global.", "apac.", "us.", "eu." and
 * the like are refused. A plain model id ("anthropic....") runs in the call's own region.
 */
export function residencyProblem(region: string, models: (string | undefined)[], allowedCsv: string): string | null {
  const allowed = allowedCsv.split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(region)) return `AI region ${region} is not in AI_ALLOWED_REGIONS (${allowed.join(', ')})`;
  const indiaOnly = allowed.every((r) => r.startsWith('ap-south-'));
  for (const m of models) {
    if (!m) continue;
    const arn = /^arn:aws:bedrock:([a-z0-9-]+):/.exec(m);
    if (arn && !allowed.includes(arn[1]!)) return `AI model ${m} is in region ${arn[1]}, which is not allowed`;
    const prefix = /^([a-z]{2,6})\./.exec(arn ? m.split('/').pop()! : m)?.[1];
    if (!prefix || ['anthropic', 'amazon', 'meta', 'mistral', 'cohere', 'openai', 'deepseek', 'qwen'].includes(prefix)) continue;
    if (prefix === 'in' && indiaOnly) continue;
    return `AI model ${m} is a cross-region profile ("${prefix}.") that can process data outside the allowed regions; use an "in." profile or an in-region model id`;
  }
  return null;
}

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
