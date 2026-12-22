import { describe, expect, it } from 'vitest';
import { residencyProblem } from '../common/config.js';
import { htmlToText, parseFeed, parseLinks } from './feeds.js';
import { aiTier } from './governance.service.js';
import { redact, restore, restoreDeep } from './redact.js';
import { evidenceExtraction, locate, narrative, unsupportedNumbers } from './tasks.js';

describe('PII redaction', () => {
  it('replaces personal data with stable placeholders and restores it', () => {
    const text = 'Priya Nair (priya.nair@bank.test, +91 98765 43210) holds PAN ABCDE1234F, Aadhaar 2345 6789 0123, card 4111 1111 1111 1111, A/c no. 123456789012, IFSC HDFC0001234, from 10.2.3.4. Email priya.nair@bank.test again.';
    const r = redact(text, ['Priya Nair', 'Ravi']);
    for (const secret of ['priya.nair@bank.test', '98765 43210', 'ABCDE1234F', '2345 6789 0123', '4111 1111 1111 1111', '123456789012', 'HDFC0001234', '10.2.3.4', 'Priya Nair']) expect(r.text).not.toContain(secret);
    expect(r.text.match(/\[EMAIL_1\]/g)).toHaveLength(2); // same value, same placeholder
    expect(r.text).toContain('[PERSON_1]');
    expect(restore(r.text, r.map)).toBe(text);
    expect(restoreDeep({ a: ['[PAN_1] is on file'] }, r.map)).toEqual({ a: ['ABCDE1234F is on file'] });
  });
  it('leaves non-card digit runs and ordinary text alone', () => {
    const r = redact('Invoice 1234 5678 9012 3456 totals 12,500 for 2026 Q3.');
    expect(r.text).toContain('1234 5678 9012 3456'); // fails the Luhn check
    expect(r.count).toBe(0);
  });
});

describe('data residency', () => {
  const india = 'ap-south-1,ap-south-2';
  it('accepts India profiles and in-region models in Mumbai or Hyderabad', () => {
    expect(residencyProblem('ap-south-1', ['in.anthropic.claude-sonnet-5', 'anthropic.claude-haiku-4-5-20251001-v1:0'], india)).toBeNull();
    expect(residencyProblem('ap-south-2', ['in.anthropic.claude-opus-5'], india)).toBeNull();
  });
  it('refuses other regions and cross-region profiles that can leave India', () => {
    expect(residencyProblem('us-east-1', ['anthropic.x'], india)).toMatch(/not in AI_ALLOWED_REGIONS/);
    expect(residencyProblem('ap-south-1', ['global.anthropic.claude-sonnet-5'], india)).toMatch(/cross-region profile/);
    expect(residencyProblem('ap-south-1', ['apac.anthropic.claude-sonnet-5'], india)).toMatch(/cross-region/);
    expect(residencyProblem('ap-south-1', ['arn:aws:bedrock:us-east-1:111:inference-profile/us.anthropic.x'], india)).toMatch(/us-east-1/);
  });
});

describe('grounding checks', () => {
  it('finds quotes despite whitespace differences and rejects invented ones', () => {
    const src = 'Period covered:\n1 April 2026 to  30 June 2026.\nAccounts removed: 37.';
    expect(locate(src, 'Period covered: 1 April 2026 to 30 June 2026.')).toEqual({ start: 0, end: 46 });
    expect(locate(src, 'Accounts removed: 73.')).toBeNull();
    const ctx = { text: src, fields: [{ name: 'removed', description: 'accounts removed' }, { name: 'period', description: 'period' }] };
    const out = evidenceExtraction.validate({ fields: [{ name: 'removed', value: '37', quote: 'Accounts removed: 37.' }, { name: 'period', value: 'Q1', quote: 'Period covered: 1 Jan 2026' }, { name: 'other', value: 'x', quote: 'Accounts removed: 37.' }] }, ctx);
    expect(out.fields.map((f) => f.name)).toEqual(['removed']);
  });
  it('flags numbers in a narrative that are not among the facts', () => {
    const facts = { active_risks: 42, appetite_breaches: 3, residual_high: '7' };
    expect(unsupportedNumbers('We hold 42 active risks; 7 are high and 3 breach appetite in 2026.', facts)).toEqual([]);
    expect(unsupportedNumbers('We hold 45 active risks, up 12.5%.', facts)).toEqual(['45', '12.5']);
    expect(() => narrative.validate({ text: 'There are 45 active risks and nothing else to report here.' }, { kind: 'x', audience: 'y', facts })).toThrow(/not in the facts/);
  });
});

describe('feeds', () => {
  it('parses RSS with HTML descriptions (RBI style) and Atom', () => {
    const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>RBI</title>
      <item><title><![CDATA[Master Direction – IT Governance]]></title><link>https://www.rbi.org.in/scripts/NotificationUser.aspx?Id=1&amp;Mode=0</link>
      <description><![CDATA[<table><tr><td><p>RBI/2026-27/1<br>Banks shall report incidents within 6 hours.</p></td></tr></table>]]></description><pubDate>Mon, 12 Oct 2026 23:55:00</pubDate></item></channel></rss>`;
    const items = parseFeed(rss);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: 'Master Direction – IT Governance', url: 'https://www.rbi.org.in/scripts/NotificationUser.aspx?Id=1&Mode=0' });
    expect(items[0]!.excerpt).toContain('Banks shall report incidents within 6 hours.');
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>tag:x,2026:1</id><title>Advisory</title><link href="https://x.test/a1"/><updated>2026-12-01T00:00:00Z</updated><summary>Patch now</summary></entry></feed>`;
    expect(parseFeed(atom)[0]).toMatchObject({ guid: 'tag:x,2026:1', url: 'https://x.test/a1', excerpt: 'Patch now' });
    expect(() => parseFeed('<html></html>')).toThrow();
  });
  it('picks listing-page links matching a pattern', () => {
    const html = '<a href="/documents/1">IRDAI circular on cyber security</a><a href="/about">About</a><a href="https://other.test/documents/2">Another circular here</a>';
    expect(parseLinks(html, 'https://policyholder.gov.in/web/guest/circulars', '/documents/').map((l) => l.url)).toEqual(['https://policyholder.gov.in/documents/1', 'https://other.test/documents/2']);
    expect(htmlToText('<p>A&amp;B&nbsp;&#8377;5 &#x20B9;6</p>')).toBe('A&B ₹5 ₹6');
    expect(htmlToText('&amp;lt;b&amp;gt;')).toBe('&lt;b&gt;'); // decoded once only
  });
});

describe('AI system tiering', () => {
  it('makes credit decisions about customers high, internal tools low', () => {
    expect(aiTier({ purpose: 'Scores retail loan applications for credit approval', personalData: true, dataCategories: ['financial'], automatedDecisions: true, affects: ['applicants'] }).tier).toBe('high');
    expect(aiTier({ purpose: 'Summarises customer emails for agents', personalData: true, dataCategories: ['contact'], automatedDecisions: false, affects: ['customers'] }).tier).toBe('medium');
    expect(aiTier({ purpose: 'Drafts internal meeting notes', personalData: false, dataCategories: [], automatedDecisions: false, affects: ['internal_only'] }).tier).toBe('low');
  });
});
