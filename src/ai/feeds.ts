import { XMLParser } from 'fast-xml-parser';
import { assertSafeUrl, type OutboundPolicy } from '../integration/outbound.js';

export interface FeedItem { guid: string; title: string; url: string | null; publishedAt: Date | null; excerpt: string | null }

const MAX_BYTES = 3 * 1024 * 1024;

/** GET through the outbound SSRF policy, following at most three redirects (each re-checked), size-capped. */
export async function fetchText(url: string, policy: OutboundPolicy, timeoutMs = 15_000): Promise<string> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    await assertSafeUrl(current, policy);
    const res = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'ERM-RegWatch/1.0', accept: 'application/rss+xml, application/atom+xml, application/xml, text/html;q=0.8' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location')!, current).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > MAX_BYTES) throw new Error('response too large');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('response too large');
    return buf.toString('utf8');
  }
  throw new Error('too many redirects');
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
const codePoint = (e: string) => {
  const n = e.toLowerCase().startsWith('#x') ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
};

/** Visible text of an HTML fragment: tags removed, entities decoded, whitespace collapsed. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/tr>|<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    // One pass, so an encoded "&amp;lt;" becomes "&lt;" and is not decoded a second time.
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39|#\d{1,7}|#x[0-9a-f]{1,6});/gi, (_, e: string) => ENTITIES[e.toLowerCase()] ?? codePoint(e))
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

const asText = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : v && typeof v === 'object' && '#text' in v ? String((v as Record<string, unknown>)['#text']) : '');
const date = (v: unknown) => {
  const s = asText(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** RSS 2.0 or Atom. Items without a title or an identity are skipped. */
export function parseFeed(xml: string): FeedItem[] {
  const p = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', processEntities: true, htmlEntities: true, cdataPropName: false });
  const doc = p.parse(xml) as Record<string, any>;
  const out: FeedItem[] = [];
  const items = doc.rss?.channel?.item ?? doc['rdf:RDF']?.item;
  if (items) {
    for (const it of Array.isArray(items) ? items : [items]) {
      const link = asText(it.link) || null;
      const guid = asText(it.guid) || link || asText(it.title);
      const title = htmlToText(asText(it.title));
      if (!title || !guid) continue;
      out.push({ guid: guid.slice(0, 1000), title: title.slice(0, 500), url: link, publishedAt: date(it.pubDate ?? it['dc:date']), excerpt: htmlToText(asText(it.description)).slice(0, 8000) || null });
    }
    return out;
  }
  const entries = doc.feed?.entry;
  if (entries) {
    for (const e of Array.isArray(entries) ? entries : [entries]) {
      const links = Array.isArray(e.link) ? e.link : e.link ? [e.link] : [];
      const link = (links.find((l: Record<string, string>) => !l['@rel'] || l['@rel'] === 'alternate') ?? links[0])?.['@href'] ?? null;
      const title = htmlToText(asText(e.title));
      const guid = asText(e.id) || link;
      if (!title || !guid) continue;
      out.push({ guid: guid.slice(0, 1000), title: title.slice(0, 500), url: link, publishedAt: date(e.published ?? e.updated), excerpt: htmlToText(asText(e.summary ?? e.content)).slice(0, 8000) || null });
    }
    return out;
  }
  throw new Error('not an RSS or Atom feed');
}

/** Links on a listing page whose address contains the pattern; the link text is the title. */
export function parseLinks(html: string, baseUrl: string, pattern: string): FeedItem[] {
  const out = new Map<string, FeedItem>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let href: string;
    try {
      href = new URL(m[1]!, baseUrl).toString();
    } catch {
      continue;
    }
    if (!href.includes(pattern) || !/^https?:/.test(href)) continue;
    const title = htmlToText(m[2]!);
    if (title.length < 5 || out.has(href)) continue;
    out.set(href, { guid: href, title: title.slice(0, 500), url: href, publishedAt: null, excerpt: null });
    if (out.size >= 100) break;
  }
  return [...out.values()];
}
