/**
 * RFC 4180 CSV parser: quoted fields, escaped quotes, CRLF or LF, a UTF-8 BOM, and ',' or ';'
 * (detected from the header line, since spreadsheets saved in many locales use ';').
 */
export function parseCsv(text: string, maxRows = 20_000): { headers: string[]; rows: Record<string, string>[] } {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const records: string[][] = [];
  let field = '';
  let rec: string[] = [];
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === '') quoted = true;
    else if (ch === sep) {
      rec.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      rec.push(field);
      records.push(rec);
      rec = [];
      field = '';
      if (records.length > maxRows + 1) throw new Error(`more than ${maxRows} rows`);
    } else field += ch;
  }
  if (quoted) throw new Error('unterminated quoted field');
  if (field !== '' || rec.length) {
    rec.push(field);
    records.push(rec);
  }
  if (records.length > maxRows + 1) throw new Error(`more than ${maxRows} rows`);
  const nonEmpty = records.filter((r) => r.some((c) => c.trim() !== ''));
  if (!nonEmpty.length) return { headers: [], rows: [] };
  const headers = nonEmpty[0]!.map((h) => h.trim());
  if (new Set(headers).size !== headers.length) throw new Error('duplicate column headers');
  return {
    headers,
    rows: nonEmpty.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()]))),
  };
}
