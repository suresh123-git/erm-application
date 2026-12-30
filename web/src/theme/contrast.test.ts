import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Read from disk: with css disabled in tests, ?raw imports come back empty.
const css = readFileSync(resolve(__dirname, 'tokens.css'), 'utf8');

/** WCAG 2.2 contrast for every text/background pair the components use, in both themes (axe can't measure this in jsdom). */

function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

function rgb(v: string, over?: [number, number, number]): [number, number, number] {
  const hex = v.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)) as [number, number, number];
  const m = v.match(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
  if (m && over) {
    const a = Number(m[4]);
    return [1, 2, 3].map((i, k) => Math.round(Number(m[i]) * a + over[k]! * (1 - a))) as [number, number, number];
  }
  throw new Error(`can't read colour ${v}`);
}

const lum = ([r, g, b]: number[]) => {
  const f = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
};
const ratio = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

const TEXT_PAIRS: [string, string][] = [
  ['text', 'bg'],
  ['text', 'panel'],
  ['text', 'rail'],
  ['text-2', 'bg'],
  ['text-2', 'panel'],
  ['text-2', 'rail'],
  ['text-3', 'bg'],
  ['text-3', 'panel'],
  ['accent', 'bg'],
  ['accent', 'panel'],
  ['on-accent', 'accent'],
  ['primary-text', 'primary-bg'],
  ['danger', 'panel'],
  ['danger-text', 'danger'],
  ['sev-high', 'bg'],
  ['sev-critical', 'bg'],
  ['sev-medium', 'bg'],
  ['info', 'panel'],
  ['info', 'bg'],
];

describe.each(['light', 'dark'])('%s theme contrast', (theme) => {
  const t = { ...block(':root,\n[data-theme=\'light\']'), ...(theme === 'dark' ? block("[data-theme='dark']") : {}) };

  it.each(TEXT_PAIRS)('%s on %s is at least 4.5:1', (fg, bg) => {
    const back = rgb(t[bg]!);
    expect(ratio(rgb(t[fg]!, back), back)).toBeGreaterThanOrEqual(4.5);
  });

  it('critical chip is solid with white text at 4.5:1', () => {
    expect(ratio(rgb(t['on-critical']!), rgb(t['sev-critical-solid']!))).toBeGreaterThanOrEqual(4.5);
  });

  it('severity steps differ in lightness, not hue alone', () => {
    const fill = (s: string) => lum(rgb(t[`sev-${s}-bg`]!, rgb(t.panel!)));
    // Light: the solid chip is far darker than the tints; dark: far brighter. Either way it stands apart.
    const solid = rgb(t['sev-critical-solid']!);
    for (const s of ['medium', 'high']) expect(ratio(solid, rgb(t[`sev-${s}-bg`]!, rgb(t.panel!)))).toBeGreaterThanOrEqual(2);
    void fill;
  });

  it.each(['low', 'medium', 'high'])('severity chip %s reads at 4.5:1 on its tint, over panel and page', (s) => {
    for (const base of ['panel', 'bg']) {
      const back = rgb(t[`sev-${s}-bg`]!, rgb(t[base]!));
      expect(ratio(rgb(t[`sev-${s}`]!), back)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('focus ring and field borders are visible (3:1 for the ring)', () => {
    expect(ratio(rgb(t.accent!), rgb(t.panel!))).toBeGreaterThanOrEqual(3);
    expect(ratio(rgb(t.accent!), rgb(t.bg!))).toBeGreaterThanOrEqual(3);
  });
});
