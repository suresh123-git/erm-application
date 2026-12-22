import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Office formats converted to PDF for preview. PDFs, images and text are previewed as they are. */
export const CONVERTIBLE = new Set([
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/rtf',
]);
export const AS_IS = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv']);

/** Turns an Office document into a PDF (EVD-04). */
export interface PreviewConverter {
  toPdf(data: Buffer, filename: string): Promise<Buffer>;
}
export const PREVIEW_CONVERTER = Symbol('PREVIEW_CONVERTER');

/**
 * Gotenberg (a LibreOffice service in its own container), for production: untrusted documents are
 * parsed away from the API process.
 */
export class GotenbergConverter implements PreviewConverter {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
  ) {}
  async toPdf(data: Buffer, filename: string): Promise<Buffer> {
    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(data)]), filename.replace(/[^\w.-]/g, '_'));
    const res = await fetch(new URL('forms/libreoffice/convert', this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`), {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`preview service ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
}

/** Local LibreOffice, for development. Each run gets a throwaway profile so macros and settings never persist. */
export class SofficeConverter implements PreviewConverter {
  constructor(
    private readonly bin: string,
    private readonly timeoutMs: number,
  ) {}
  async toPdf(data: Buffer, filename: string): Promise<Buffer> {
    const dir = await mkdtemp(join(tmpdir(), 'erm-preview-'));
    try {
      const ext = (filename.match(/\.[A-Za-z0-9]{1,5}$/)?.[0] ?? '.bin').toLowerCase();
      const input = join(dir, `in${ext}`);
      await writeFile(input, data);
      await run(this.bin, ['--headless', '--norestore', `-env:UserInstallation=file://${dir}/profile`, '--convert-to', 'pdf', '--outdir', dir, input], {
        timeout: this.timeoutMs,
        killSignal: 'SIGKILL',
      });
      return await readFile(join(dir, 'in.pdf'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
