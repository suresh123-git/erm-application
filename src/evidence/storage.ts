import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

/** Where evidence files live. Production should use S3 (versioned, encrypted with per-tenant KMS keys). */
export interface BlobStore {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
  /** Re-encrypts a stored object under a tenant's new key (ENT-02). Stores without keys omit it. */
  rekey?(key: string, kmsKeyArn: string): Promise<void>;
  /** Cross-region replication state of an object (ENT-03), where the store replicates. */
  replicationStatus?(key: string): Promise<string | null>;
}
export const BLOB_STORE = Symbol('BLOB_STORE');

/** Development adapter: one file per blob under a root folder; refuses keys that escape it. */
export class FileBlobStore implements BlobStore {
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }
  private path(key: string) {
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root + sep)) throw new Error('invalid storage key');
    return p;
  }
  async put(key: string, data: Buffer) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data, { flag: 'wx' });
  }
  get(key: string) {
    return readFile(this.path(key));
  }
  async remove(key: string) {
    await rm(this.path(key), { force: true });
  }
}

export type ScanResult = 'clean' | 'infected' | 'not_scanned';
/** Malware scanning port. Swap in a ClamAV (or cloud) adapter for production. */
export interface Scanner {
  scan(data: Buffer): Promise<ScanResult>;
}
export const SCANNER = Symbol('SCANNER');

// The industry-standard harmless test signature, so the blocking path can be tested end to end.
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/** Default adapter: blocks the EICAR test file and honestly reports everything else as not scanned. */
export class EicarOnlyScanner implements Scanner {
  async scan(data: Buffer): Promise<ScanResult> {
    return data.includes(EICAR) ? 'infected' : 'not_scanned';
  }
}

export const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
