import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClamAvScanner } from '../src/evidence/clamav.js';
import { GotenbergConverter } from '../src/evidence/preview.js';

// Runs against the real services in CI (the "adapters" job starts ClamAV and Gotenberg containers).
// Skipped elsewhere.
const clamHost = process.env.LIVE_CLAMAV_HOST;
const gotenbergUrl = process.env.LIVE_GOTENBERG_URL;
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

describe.skipIf(!clamHost)('real ClamAV', () => {
  const scanner = new ClamAvScanner(clamHost!, Number(process.env.LIVE_CLAMAV_PORT ?? 3310), 60_000);
  beforeAll(async () => {
    for (let i = 0; i < 60 && !(await scanner.ping()); i++) await new Promise((r) => setTimeout(r, 5_000));
  }, 320_000);

  it('answers PING, passes a clean file and finds the EICAR signature', async () => {
    expect(await scanner.ping()).toBe(true);
    expect(await scanner.scan(Buffer.from('Quarterly access review: complete.'))).toBe('clean');
    expect(await scanner.scan(Buffer.from(EICAR))).toBe('infected');
    expect(await scanner.scan(Buffer.alloc(2 * 1024 * 1024, 'z'))).toBe('clean');
  }, 120_000);
});

describe.skipIf(!gotenbergUrl)('real Gotenberg', () => {
  const conv = new GotenbergConverter(gotenbergUrl!, 120_000);
  afterAll(() => undefined);
  it('turns an RTF document into a PDF', async () => {
    const pdf = await conv.toPdf(Buffer.from('{\\rtf1\\ansi Information security policy, version 3.\\par}'), 'policy.rtf');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  }, 120_000);
});
