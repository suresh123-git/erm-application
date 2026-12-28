import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Charts for the analytics screens. Colours are the validated categorical slots (--series-1..4),
 * assigned in fixed order to entities, never to rank. Every chart has a table view, and its
 * hover layer also answers to the arrow keys, so nothing is mouse- or colour-only.
 */
const W = 640;
const PAD = { top: 24, right: 96, bottom: 34, left: 64 };

/** Fixed slot per entity key: sorted keys keep their colour when a filter removes others. */
export const seriesColour = (i: number) => `var(--series-${(i % 4) + 1})`;

export function ChartFrame({ title, table, children, caption }: { title: string; table: ReactNode; children: ReactNode; caption?: string }) {
  const { t } = useTranslation();
  const [asTable, setAsTable] = useState(false);
  const id = useId();
  return (
    <figure className="chart" aria-labelledby={`${id}-t`}>
      <div className="chart__head">
        <figcaption id={`${id}-t`} className="chart__title">
          {title}
        </figcaption>
        <button type="button" className="btn btn--small btn--quiet" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
          {asTable ? t('chart.showChart') : t('chart.showTable')}
        </button>
      </div>
      {asTable ? table : children}
      {caption && <p className="chart__caption">{caption}</p>}
    </figure>
  );
}

const log = Math.log10;
/** A top for the value axis that splits into four round steps (0, 1, 2, 3, 4 rather than 0, 1.3, 2.5 …). */
export const niceMax = (v: number) => {
  if (v <= 0) return 4;
  const raw = v / 4;
  const p = 10 ** Math.floor(log(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= raw)! * 4;
};

/** The tightest round top at or above v (for probabilities, where quarter steps read well). */
const niceTop = (v: number) => {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(log(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v)!;
};

/** Spread label positions apart so no two sit closer than `gap`, keeping their order. */
export function spreadLabels(ys: number[], gap = 14): number[] {
  const order = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < order.length; k++) if (order[k]!.y - order[k - 1]!.y < gap) order[k]!.y = order[k - 1]!.y + gap;
  const out = new Array<number>(ys.length);
  for (const o of order) out[o.i] = o.y;
  return out;
}

export interface CurvePoint {
  loss: number;
  probability: number;
}

/**
 * A loss exceedance curve: for each loss, the chance that a year's total loss is bigger. Losses run
 * on a log scale (they span several orders of magnitude); markers show return periods.
 */
export function LossCurve({
  series,
  markers = [],
  money,
  label,
  height = 300,
}: {
  series: { key: string; label: string; points: CurvePoint[] }[];
  markers?: { loss: number; label: string }[];
  money: (n: number) => string;
  label: string;
  height?: number;
}) {
  const { t } = useTranslation();
  const H = height;
  const pts = series.map((s) => s.points.filter((p) => p.loss > 0).sort((a, b) => a.loss - b.loss));
  const all = pts.flat();
  const [hover, setHover] = useState<number | null>(null);
  const geo = useMemo(() => {
    if (!all.length) return null;
    const lo = Math.min(...all.map((p) => p.loss), ...markers.map((m) => m.loss).filter((m) => m > 0));
    const hi = Math.max(...all.map((p) => p.loss), ...markers.map((m) => m.loss));
    const x0 = Math.floor(log(lo));
    const x1 = Math.ceil(log(hi));
    const yMax = niceTop(Math.max(...all.map((p) => p.probability)));
    const x = (v: number) => PAD.left + ((log(Math.max(v, 10 ** x0)) - x0) / Math.max(x1 - x0, 1)) * (W - PAD.left - PAD.right);
    const y = (p: number) => PAD.top + (1 - p / yMax) * (H - PAD.top - PAD.bottom);
    const xTicks = Array.from({ length: x1 - x0 + 1 }, (_, i) => 10 ** (x0 + i));
    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);
    return { x, y, xTicks, yTicks };
  }, [all, markers, H]);
  if (!geo) return <p className="muted">{t('chart.noLoss')}</p>;
  const lead = pts[0] ?? [];
  const at = hover === null ? null : lead[Math.max(0, Math.min(lead.length - 1, hover))];
  const pct = (p: number) => `${(p * 100).toLocaleString('en-IN', { maximumFractionDigits: p < 0.01 ? 2 : 1 })}%`;
  const move = (clientX: number, rect: DOMRect) => {
    const vx = ((clientX - rect.left) / rect.width) * W;
    let best = 0;
    lead.forEach((p, i) => {
      if (Math.abs(geo.x(p.loss) - vx) < Math.abs(geo.x(lead[best]!.loss) - vx)) best = i;
    });
    setHover(best);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight') setHover((h) => Math.min(lead.length - 1, (h ?? -1) + 1));
    else if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? lead.length) - 1));
    else if (e.key === 'Escape') setHover(null);
    else return;
    e.preventDefault();
  };
  const tipLeft = at ? (geo.x(at.loss) / W) * 100 : 0;
  return (
    <div className="chart__plot" onMouseLeave={() => setHover(null)}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={label}
        tabIndex={0}
        onKeyDown={keys}
        onBlur={() => setHover(null)}
        onMouseMove={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())}
      >
        <title>{label}</title>
        {geo.yTicks.map((v) => (
          <g key={`y${v}`}>
            <line className="chart__grid" x1={PAD.left} x2={W - PAD.right} y1={geo.y(v)} y2={geo.y(v)} />
            <text className="chart__tick" x={PAD.left - 8} y={geo.y(v)} textAnchor="end" dominantBaseline="middle">
              {pct(v)}
            </text>
          </g>
        ))}
        {geo.xTicks.map((v) => (
          <text key={`x${v}`} className="chart__tick" x={geo.x(v)} y={H - PAD.bottom + 18} textAnchor="middle">
            {money(v)}
          </text>
        ))}
        <line className="chart__axis" x1={PAD.left} x2={W - PAD.right} y1={H - PAD.bottom} y2={H - PAD.bottom} />
        {markers.map((m, i) => (
          // labels alternate sides of their lines so neighbouring return periods never overlap
          <g key={m.label}>
            <line className="chart__marker" x1={geo.x(m.loss)} x2={geo.x(m.loss)} y1={PAD.top} y2={H - PAD.bottom} />
            <text className="chart__marker-label" x={geo.x(m.loss) + (i % 2 ? 6 : -6)} y={PAD.top - 8} textAnchor={i % 2 ? 'start' : 'end'}>
              {m.label}
            </text>
          </g>
        ))}
        {pts.map((p, i) => (
          <g key={series[i]!.key}>
            <polyline className="chart__line" style={{ stroke: seriesColour(i) }} points={p.map((d) => `${geo.x(d.loss)},${geo.y(d.probability)}`).join(' ')} />
            {p.length > 0 && series.length > 1 && (
              <text className="chart__direct" x={Math.min(geo.x(p[0]!.loss) + 8, W - PAD.right)} y={geo.y(p[0]!.probability) - 8}>
                {series[i]!.label}
              </text>
            )}
          </g>
        ))}
        {at && (
          <g>
            <line className="chart__crosshair" x1={geo.x(at.loss)} x2={geo.x(at.loss)} y1={PAD.top} y2={H - PAD.bottom} />
            <circle className="chart__dot" cx={geo.x(at.loss)} cy={geo.y(at.probability)} r={5} style={{ fill: seriesColour(0) }} />
          </g>
        )}
      </svg>
      {at && (
        <div className="chart__tip" role="status" style={{ left: `${tipLeft}%`, transform: tipLeft > 60 ? 'translateX(-100%)' : undefined }}>
          <b>{money(at.loss)}</b>
          <span>{t('chart.chanceAbove', { pct: pct(at.probability) })}</span>
          {at.probability > 0 && <span className="muted">{t('chart.oneIn', { years: Math.max(1, Math.round(1 / at.probability)).toLocaleString('en-IN') })}</span>}
        </div>
      )}
    </div>
  );
}

/** The curve as a table: the losses at the standard return periods, then every plotted point. */
export function CurveTable({ points, money, caption }: { points: CurvePoint[]; money: (n: number) => string; caption: string }) {
  const { t } = useTranslation();
  return (
    <div className="table-wrap">
      <table className="t">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="num">
              {t('chart.loss')}
            </th>
            <th scope="col" className="num">
              {t('chart.chance')}
            </th>
            <th scope="col" className="num">
              {t('chart.aboutOnceIn')}
            </th>
          </tr>
        </thead>
        <tbody>
          {points
            .filter((p) => p.loss > 0)
            .map((p) => (
              <tr key={p.loss}>
                <td className="num">{money(p.loss)}</td>
                <td className="num">{`${(p.probability * 100).toFixed(p.probability < 0.01 ? 2 : 1)}%`}</td>
                <td className="num">{p.probability > 0 ? t('chart.years', { count: Math.max(1, Math.round(1 / p.probability)) }) : '—'}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A trend over snapshot periods, one line per group. Up to four groups are named at their line
 * ends as well as in the legend; more than eight would need more hues than are safe, so the
 * caller shows the first eight and the table has the rest.
 */
export function TrendChart({
  periods,
  series,
  format,
  label,
  periodLabel,
  height = 260,
  integer = false,
}: {
  periods: string[];
  series: { key: string; label: string; values: number[] }[];
  format: (n: number) => string;
  label: string;
  periodLabel: (p: string) => string;
  height?: number;
  /** Counts: every gridline on a whole number. */
  integer?: boolean;
}) {
  const { t } = useTranslation();
  const H = height;
  const [hover, setHover] = useState<number | null>(null);
  const top = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const max = integer ? Math.max(4, Math.ceil(top / 4) * 4) : top;
  const n = periods.length;
  const x = (i: number) => PAD.left + (n <= 1 ? 0.5 : i / (n - 1)) * (W - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + (1 - v / max) * (H - PAD.top - PAD.bottom);
  const direct = series.length >= 2 && series.length <= 4;
  const labelY = spreadLabels(series.map((s) => y(s.values[n - 1] ?? 0)));
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight') setHover((h) => Math.min(n - 1, (h ?? -1) + 1));
    else if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? n) - 1));
    else if (e.key === 'Escape') setHover(null);
    else return;
    e.preventDefault();
  };
  if (!n) return <p className="muted">{t('chart.noPeriods')}</p>;
  const tipLeft = hover === null ? 0 : (x(hover) / W) * 100;
  return (
    <>
      {series.length >= 2 && (
        <ul className="chart__legend" aria-label={t('chart.legend')}>
          {series.map((s, i) => (
            <li key={s.key}>
              <span className="chart__swatch" style={{ background: seriesColour(i) }} aria-hidden="true" />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      <div className="chart__plot" onMouseLeave={() => setHover(null)}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={label}
          tabIndex={0}
          onKeyDown={keys}
          onBlur={() => setHover(null)}
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const vx = ((e.clientX - r.left) / r.width) * W;
            let best = 0;
            for (let i = 0; i < n; i++) if (Math.abs(x(i) - vx) < Math.abs(x(best) - vx)) best = i;
            setHover(best);
          }}
        >
          <title>{label}</title>
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <g key={f}>
              <line className="chart__grid" x1={PAD.left} x2={W - PAD.right} y1={y(f * max)} y2={y(f * max)} />
              <text className="chart__tick" x={PAD.left - 8} y={y(f * max)} textAnchor="end" dominantBaseline="middle">
                {format(f * max)}
              </text>
            </g>
          ))}
          {periods.map((p, i) => (
            <text key={p} className="chart__tick" x={x(i)} y={H - PAD.bottom + 18} textAnchor="middle">
              {periodLabel(p)}
            </text>
          ))}
          <line className="chart__axis" x1={PAD.left} x2={W - PAD.right} y1={H - PAD.bottom} y2={H - PAD.bottom} />
          {hover !== null && <line className="chart__crosshair" x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} />}
          {series.map((s, si) => (
            <g key={s.key}>
              <polyline className="chart__line" style={{ stroke: seriesColour(si) }} points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
              {s.values.map((v, i) => (
                <circle key={i} className="chart__dot" cx={x(i)} cy={y(v)} r={hover === i ? 5 : 4} style={{ fill: seriesColour(si) }} />
              ))}
              {direct && (
                <text className="chart__direct" x={x(n - 1) + 10} y={labelY[si]} dominantBaseline="middle">
                  {s.label}
                </text>
              )}
            </g>
          ))}
        </svg>
        {hover !== null && (
          <div className="chart__tip" role="status" style={{ left: `${tipLeft}%`, transform: tipLeft > 60 ? 'translateX(-100%)' : undefined }}>
            <b>{periodLabel(periods[hover]!)}</b>
            {series.map((s, si) => (
              <span key={s.key} className="chart__tip-row">
                <span className="chart__swatch" style={{ background: seriesColour(si) }} aria-hidden="true" />
                {series.length > 1 && `${s.label}: `}
                <b>{format(s.values[hover] ?? 0)}</b>
              </span>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

/** A thin horizontal share bar for ranked tables; the number beside it carries the value. */
export function ShareBar({ pct, label }: { pct: number; label: string }) {
  return (
    <span className="share">
      <span className="share__bar" aria-hidden="true">
        <span style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
      </span>
      <span className="num">{label}</span>
    </span>
  );
}
