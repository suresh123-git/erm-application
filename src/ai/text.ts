import { badRequest } from '../common/errors.js';

/** Most characters of a document sent to a model; longer documents are cut, and the cut is said. */
export const MAX_DOCUMENT_CHARS = 60_000;

/**
 * Plain text from a stored evidence file (AIA-03). PDF and Word are read in-process; scanned PDFs
 * without a text layer give no text and are refused rather than guessed at.
 */
export async function documentText(mime: string, data: Buffer): Promise<{ text: string; truncated: boolean }> {
  let text: string;
  if (mime === 'application/pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(data));
    const r = await extractText(pdf, { mergePages: true });
    text = Array.isArray(r.text) ? r.text.join('\n') : r.text;
  } else if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    const mammoth = (await import('mammoth')).default;
    text = (await mammoth.extractRawText({ buffer: data })).value;
  } else if (mime.startsWith('text/')) {
    text = data.toString('utf8');
  } else {
    throw badRequest('unsupported_document', 'Text can be read from PDF, Word and plain-text files only');
  }
  text = text.replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').trim();
  if (text.length < 20) throw badRequest('no_text', 'The document has no readable text (a scanned image needs OCR first)');
  return text.length > MAX_DOCUMENT_CHARS ? { text: text.slice(0, MAX_DOCUMENT_CHARS), truncated: true } : { text, truncated: false };
}
