import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv.js';

describe('parseCsv', () => {
  it('handles quotes, escaped quotes, embedded newlines, CRLF and a BOM', () => {
    const { headers, rows } = parseCsv('\uFEFFRisk,Description\r\n"Vendor fraud","Says ""urgent"", then\nchanges bank"\r\nPlain,\r\n');
    expect(headers).toEqual(['Risk', 'Description']);
    expect(rows).toEqual([{ Risk: 'Vendor fraud', Description: 'Says "urgent", then\nchanges bank' }, { Risk: 'Plain', Description: '' }]);
  });

  it('detects semicolon files and skips blank lines', () => {
    expect(parseCsv('a;b\n1;2\n\n;\n3;4').rows).toEqual([{ a: '1', b: '2' }, { a: '3', b: '4' }]);
  });

  it('rejects broken files', () => {
    expect(() => parseCsv('a,a\n1,2')).toThrow(/duplicate/);
    expect(() => parseCsv('a\n"open')).toThrow(/unterminated/);
    expect(() => parseCsv('a\n1\n2\n3', 2)).toThrow(/more than 2 rows/);
  });
});
