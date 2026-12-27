/**
 * A deterministic force layout (Fruchterman–Reingold) for the risk network: the same risks and
 * links always land in the same places, so a screenshot in a board pack matches what people see.
 */
export interface Pos {
  x: number;
  y: number;
}

export function forceLayout(ids: string[], links: { a: string; b: string }[], w: number, h: number, opts: { centre?: string | null; iterations?: number } = {}): Map<string, Pos> {
  const n = ids.length;
  const out = new Map<string, Pos>();
  if (n === 0) return out;
  const order = [...ids].sort();
  const pos = order.map((_, i) => {
    const a = (2 * Math.PI * i) / n;
    return { x: w / 2 + (w / 3) * Math.cos(a), y: h / 2 + (h / 3) * Math.sin(a) };
  });
  const ix = new Map(order.map((id, i) => [id, i]));
  if (n === 1) {
    out.set(order[0]!, { x: w / 2, y: h / 2 });
    return out;
  }
  const k = Math.sqrt((w * h) / n) * 0.75;
  const edges = links.map((l) => [ix.get(l.a), ix.get(l.b)] as const).filter((e): e is readonly [number, number] => e[0] !== undefined && e[1] !== undefined && e[0] !== e[1]);
  const centre = opts.centre ? ix.get(opts.centre) : undefined;
  const iters = opts.iterations ?? 300;
  let temp = w / 8;
  for (let it = 0; it < iters; it++) {
    const d = pos.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        let dx = pos[i]!.x - pos[j]!.x;
        let dy = pos[i]!.y - pos[j]!.y;
        let dist = Math.hypot(dx, dy);
        if (dist < 0.01) {
          dx = 0.01 * (i - j);
          dy = 0.01;
          dist = Math.hypot(dx, dy);
        }
        const f = (k * k) / dist;
        d[i]!.x += (dx / dist) * f;
        d[i]!.y += (dy / dist) * f;
        d[j]!.x -= (dx / dist) * f;
        d[j]!.y -= (dy / dist) * f;
      }
    for (const [a, b] of edges) {
      const dx = pos[a]!.x - pos[b]!.x;
      const dy = pos[a]!.y - pos[b]!.y;
      const dist = Math.max(Math.hypot(dx, dy), 0.01);
      const f = (dist * dist) / k;
      d[a]!.x -= (dx / dist) * f;
      d[a]!.y -= (dy / dist) * f;
      d[b]!.x += (dx / dist) * f;
      d[b]!.y += (dy / dist) * f;
    }
    for (let i = 0; i < n; i++) {
      // a gentle pull to the middle keeps unlinked risks from drifting off the canvas
      d[i]!.x += (w / 2 - pos[i]!.x) * 0.02 * k;
      d[i]!.y += (h / 2 - pos[i]!.y) * 0.02 * k;
      const len = Math.max(Math.hypot(d[i]!.x, d[i]!.y), 0.01);
      pos[i]!.x += (d[i]!.x / len) * Math.min(len, temp);
      pos[i]!.y += (d[i]!.y / len) * Math.min(len, temp);
    }
    if (centre !== undefined) pos[centre] = { x: w / 2, y: h / 2 };
    temp = Math.max(1, temp * 0.985);
  }
  // fit inside the frame with a margin for labels
  const mx = 130;
  const my = 50;
  const xs = pos.map((p) => p.x);
  const ys = pos.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sx = x1 - x0 < 1 ? 0 : (w - 2 * mx) / (x1 - x0);
  const sy = y1 - y0 < 1 ? 0 : (h - 2 * my - 20) / (y1 - y0);
  order.forEach((id, i) => out.set(id, { x: sx ? mx + (pos[i]!.x - x0) * sx : w / 2, y: sy ? my + (pos[i]!.y - y0) * sy : h / 2 }));
  return out;
}

/** Plain-words reading of a Herfindahl–Hirschman index (0–10,000), as competition regulators band it. */
export const hhiBand = (h: number) => (h >= 2500 ? 'high' : h >= 1500 ? 'moderate' : 'low');
