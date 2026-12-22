import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  HeadObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import type { AnchorRecord, AnchorStore } from '../audit/anchor.store.js';
import type { BlobStore } from '../evidence/storage.js';

export interface S3Settings {
  region: string;
  endpoint?: string;
  forcePathStyle?: boolean;
}

export function s3Client(s: S3Settings): S3Client {
  const cfg: S3ClientConfig = { region: s.region, forcePathStyle: s.forcePathStyle ?? false };
  if (s.endpoint) cfg.endpoint = s.endpoint;
  // Credentials come from the standard AWS chain: the task's IAM role in production. Never from code.
  return new S3Client(cfg);
}

/** A tenant's key refused (disabled, deleted, or its policy no longer lets us use it): not a server fault. */
function keyProblem(e: unknown): Error | null {
  const err = e as { name?: string; message?: string };
  if (/^KMS\./.test(err.name ?? '') || (err.name === 'AccessDenied' && /kms/i.test(err.message ?? ''))) {
    return Object.assign(new Error(`the tenant's encryption key cannot be used: ${err.name}`), { code: 'TENANT_KEY_UNAVAILABLE' });
  }
  return null;
}

/** Resolves the KMS key a tenant's files are encrypted with (FND-05), or null for the bucket default. */
export type TenantKeyResolver = (tenantId: string) => Promise<string | null>;

const isConflict = (e: unknown) => {
  const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
  return err.name === 'PreconditionFailed' || err.$metadata?.httpStatusCode === 412 || err.name === 'ConditionalRequestConflict';
};

/**
 * Evidence files in S3. The bucket is versioned and encrypted with KMS. Each tenant can have its own
 * KMS key, so deleting that key makes the tenant's files unreadable (crypto-shredding).
 * Writes never overwrite: a new version of a document gets a new key, and a repeated key fails.
 */
export class S3BlobStore implements BlobStore {
  constructor(
    private readonly s3: S3Client,
    private readonly bucket: string,
    private readonly keyFor: TenantKeyResolver,
  ) {}

  private async kms(key: string) {
    const tenantId = key.split('/')[0]!;
    const arn = await this.keyFor(tenantId);
    // The encryption context binds each object to its tenant; KMS logs every use of it in CloudTrail.
    return arn
      ? { ServerSideEncryption: 'aws:kms' as const, SSEKMSKeyId: arn, SSEKMSEncryptionContext: Buffer.from(JSON.stringify({ tenant: tenantId })).toString('base64') }
      : {};
  }

  async put(key: string, data: Buffer): Promise<void> {
    try {
      await this.s3.send(
        new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: data, IfNoneMatch: '*', ChecksumAlgorithm: 'SHA256', ...(await this.kms(key)) }),
      );
    } catch (e) {
      if (isConflict(e)) throw new Error(`object ${key} already exists`);
      throw keyProblem(e) ?? e;
    }
  }

  async get(key: string): Promise<Buffer> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, ChecksumMode: 'ENABLED' }));
      return Buffer.from(await res.Body!.transformToByteArray());
    } catch (e) {
      throw keyProblem(e) ?? e;
    }
  }

  /** Copies the object onto itself encrypted with the given key; earlier versions keep the old key. */
  async rekey(key: string, kmsKeyArn: string): Promise<void> {
    const tenantId = key.split('/')[0]!;
    try {
      await this.s3.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          Key: key,
          CopySource: `${this.bucket}/${encodeURIComponent(key).replace(/%2F/g, '/')}`,
          MetadataDirective: 'COPY',
          ServerSideEncryption: 'aws:kms',
          SSEKMSKeyId: kmsKeyArn,
          SSEKMSEncryptionContext: Buffer.from(JSON.stringify({ tenant: tenantId })).toString('base64'),
        }),
      );
    } catch (e) {
      throw keyProblem(e) ?? e;
    }
  }

  async replicationStatus(key: string): Promise<string | null> {
    const res = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
    return res.ReplicationStatus ?? null;
  }

  /** Retention purge: removes every version of the key, not just the latest. */
  async remove(key: string): Promise<void> {
    const listed = await this.s3.send(new ListObjectVersionsCommand({ Bucket: this.bucket, Prefix: key }));
    const objects = [...(listed.Versions ?? []), ...(listed.DeleteMarkers ?? [])]
      .filter((v) => v.Key === key)
      .map((v) => ({ Key: v.Key!, VersionId: v.VersionId }));
    if (objects.length) await this.s3.send(new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: objects, Quiet: true } }));
  }

  async ready(): Promise<void> {
    await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }
}

/**
 * Daily audit-chain anchors in S3 Object Lock, compliance mode (AUD-02). Until the retention date
 * passes, no one, including the AWS root user, can delete or overwrite an anchor, so a rewritten
 * audit chain can always be detected against it.
 */
export class S3AnchorStore implements AnchorStore {
  constructor(
    private readonly s3: S3Client,
    private readonly bucket: string,
    private readonly retentionDays: number,
  ) {}

  async write(r: AnchorRecord): Promise<string> {
    const key = `${r.tenantId}/${r.anchorDate}.json`;
    const retainUntil = new Date(Date.now() + this.retentionDays * 86_400_000);
    try {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: JSON.stringify(r, null, 2),
          ContentType: 'application/json',
          IfNoneMatch: '*',
          ChecksumAlgorithm: 'SHA256',
          ObjectLockMode: 'COMPLIANCE',
          ObjectLockRetainUntilDate: retainUntil,
        }),
      );
    } catch (e) {
      // Same behaviour as the file adapter: an anchor for a day is written once.
      if (isConflict(e)) throw Object.assign(new Error(`anchor ${key} already exists`), { code: 'EEXIST' });
      throw e;
    }
    return key;
  }

  async read(tenantId: string, anchorDate: string): Promise<AnchorRecord | null> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: `${tenantId}/${anchorDate}.json` }));
      return JSON.parse(await res.Body!.transformToString()) as AnchorRecord;
    } catch (e) {
      if ((e as { name?: string }).name === 'NoSuchKey') return null;
      throw e;
    }
  }
}
