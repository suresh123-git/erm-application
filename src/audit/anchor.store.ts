import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

export interface AnchorRecord {
  tenantId: string;
  anchorDate: string;
  headSeq: string;
  chainHeadHash: string;
  createdAt: string;
}

/** Where chain anchors are written. Production should use S3 Object Lock in compliance mode. */
export interface AnchorStore {
  write(record: AnchorRecord): Promise<string>;
  /** Reads an anchor back from the write-once store, or null if it is not there. */
  read(tenantId: string, anchorDate: string): Promise<AnchorRecord | null>;
}
export const ANCHOR_STORE = Symbol('ANCHOR_STORE');

/** Development adapter: writes each anchor as a JSON file and refuses to overwrite one. */
export class FileAnchorStore implements AnchorStore {
  constructor(private readonly root: string) {}
  async write(r: AnchorRecord): Promise<string> {
    const key = join(r.tenantId, `${r.anchorDate}.json`);
    const path = join(resolve(this.root), key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(r, null, 2), { flag: 'wx' });
    return key;
  }
  async read(tenantId: string, anchorDate: string): Promise<AnchorRecord | null> {
    try {
      return JSON.parse(await readFile(join(resolve(this.root), tenantId, `${anchorDate}.json`), 'utf8')) as AnchorRecord;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
}
