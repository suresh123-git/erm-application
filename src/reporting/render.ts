import PDFDocument from 'pdfkit';
import writeExcelFile from 'write-excel-file/node';

export interface Column<T> {
  header: string;
  value: (row: T) => string | number | boolean | Date | null | undefined;
  width?: number;
}

export const toCell = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return { value: v, type: Date, format: 'yyyy-mm-dd' };
  if (typeof v === 'number') return { value: v, type: Number };
  if (typeof v === 'boolean') return { value: v, type: Boolean };
  // Neutralise spreadsheet formula injection from user-entered text.
  const s = String(v);
  return { value: /^[=+\-@\t\r]/.test(s) ? `'${s}` : s, type: String };
};

/** One-sheet workbook with a bold header row. */
export async function toXlsx<T>(rows: T[], columns: Column<T>[], sheet: string): Promise<Buffer> {
  const data = [columns.map((c) => ({ value: c.header, fontWeight: 'bold' as const })), ...rows.map((r) => columns.map((c) => toCell(c.value(r))))];
  // write-excel-file types are strict about cell unions; the shapes above are the documented ones.
  return (await writeExcelFile(data as never, { sheet, columns: columns.map((c) => ({ width: c.width ?? 18 })) } as never).toBuffer()) as Buffer;
}

export interface PdfSection {
  heading: string;
  text?: string;
  table?: { headers: string[]; rows: (string | number | null)[][]; widths?: number[] };
}

/**
 * Plain A4 report. Creation date is fixed by the caller so the same frozen data renders the same
 * document every time.
 */
export function toPdf(title: string, subtitle: string, sections: PdfSection[], createdAt: Date): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: title, Producer: 'ERM platform', Creator: 'ERM platform', CreationDate: createdAt, ModDate: createdAt } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const width = doc.page.width - 96;
    doc.font('Helvetica-Bold').fontSize(18).text(title);
    doc.font('Helvetica').fontSize(10).fillColor('#555').text(subtitle).fillColor('#000').moveDown();
    for (const s of sections) {
      if (doc.y > doc.page.height - 140) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(13).text(s.heading).moveDown(0.3);
      if (s.text) doc.font('Helvetica').fontSize(10).text(s.text, { width }).moveDown(0.5);
      if (s.table) {
        const n = s.table.headers.length;
        const widths = s.table.widths ?? Array(n).fill(width / n);
        const row = (cells: (string | number | null)[], bold: boolean) => {
          if (doc.y > doc.page.height - 72) doc.addPage();
          const y = doc.y;
          let x = 48;
          let h = 0;
          doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
          cells.forEach((c, i) => {
            const t = c === null || c === undefined ? '' : String(c);
            doc.text(t, x, y, { width: widths[i] - 6 });
            h = Math.max(h, doc.heightOfString(t, { width: widths[i] - 6 }));
            x += widths[i];
          });
          doc.x = 48;
          doc.y = y + h + 4;
        };
        row(s.table.headers, true);
        if (!s.table.rows.length) row(['None'], false);
        for (const r of s.table.rows) row(r, false);
        doc.moveDown(0.6);
      }
    }
    doc.end();
  });
}
