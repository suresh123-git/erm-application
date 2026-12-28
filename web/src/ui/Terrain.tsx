import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Severity } from './SeverityChip';

export interface TerrainPoint {
  id: string;
  label: string;
  likelihood: number;
  impact: number;
  level: Severity | null;
  /** Where the risk would be without its controls (inherent position). Drawn as a faint ring and trail. */
  from?: { likelihood: number; impact: number };
  href?: string;
  /** Extra words for the accessible table, e.g. "3 risks" or "score 16". */
  note?: string;
  /** For aggregated cells: the number is drawn inside a larger dot instead of a side label. */
  count?: number;
}

export interface TerrainProps {
  points: TerrainPoint[];
  /** Number of likelihood and impact levels in the scoring profile. */
  levels?: { likelihood: number; impact: number };
  /** Scores where the bands change; drawn as dashed equal-score contours. */
  contours?: number[];
  width?: number;
  height?: number;
  showLabels?: boolean;
  title: string;
}

/**
 * The risk terrain: the signature chart of the product, replacing the coloured heat-map grid.
 * Position is likelihood × impact; warmth rises toward the top right; contours are lines of equal score,
 * so they mean the same thing as the tenant's band edges. A hidden table carries the same data for screen readers.
 * With linked points the chart is a group of links (an image can't contain controls).
 */
export function Terrain({ points, levels = { likelihood: 5, impact: 5 }, contours = [6, 12, 20], width = 720, height = 520, showLabels = true, title }: TerrainProps) {
  const { t } = useTranslation();
  const uid = useId().replace(/:/g, '');
  const [ml, mr, mt, mb] = [44, 16, 16, 40];
  const pw = width - ml - mr;
  const ph = height - mt - mb;
  const L = levels.likelihood;
  const I = levels.impact;
  const X = (i: number) => ml + ((i - 0.5) / I) * pw;
  const Y = (l: number) => mt + ph - ((l - 0.5) / L) * ph;
  const color = (s: Severity | null) => (s ? `var(--sev-${s})` : 'var(--text-3)');

  // Several risks in one cell: spread them on a small ring so none hides another.
  const byCell = new Map<string, TerrainPoint[]>();
  for (const p of points) {
    const k = `${p.likelihood}:${p.impact}`;
    byCell.set(k, [...(byCell.get(k) ?? []), p]);
  }
  const offset = (p: TerrainPoint) => {
    const group = byCell.get(`${p.likelihood}:${p.impact}`)!;
    if (group.length === 1) return [0, 0] as const;
    const a = (group.indexOf(p) / group.length) * Math.PI * 2 - Math.PI / 2;
    const r = Math.min(pw / I, ph / L) * 0.22;
    return [Math.cos(a) * r, Math.sin(a) * r] as const;
  };

  const contourPath = (k: number) => {
    const d: string[] = [];
    const lo = k / (L + 0.5);
    for (let n = 0; n <= 60; n++) {
      const i = lo + ((I + 0.5 - lo) * n) / 60;
      const l = k / i;
      if (l > L + 0.5 || l < 0.5 || i > I + 0.5) continue;
      d.push(`${d.length ? 'L' : 'M'}${X(i).toFixed(1)},${Y(l).toFixed(1)}`);
    }
    return d.join(' ');
  };

  return (
    <figure style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" role={points.some((p) => p.href) ? 'group' : 'img'} aria-labelledby={`${uid}-title`} style={{ display: 'block', fontFamily: 'var(--font-sans)' }}>
        <title id={`${uid}-title`}>{title}</title>
        <defs>
          <radialGradient id={`${uid}-g`} cx={ml + pw} cy={mt} r={Math.max(pw, ph) * 1.25} gradientUnits="userSpaceOnUse">
            <stop offset="0" style={{ stopColor: 'var(--sev-critical)', stopOpacity: 0.55 }} />
            <stop offset="0.3" style={{ stopColor: 'var(--sev-high)', stopOpacity: 0.35 }} />
            <stop offset="0.58" style={{ stopColor: 'var(--sev-medium)', stopOpacity: 0.16 }} />
            <stop offset="1" style={{ stopColor: 'var(--sev-low)', stopOpacity: 0.08 }} />
          </radialGradient>
          <filter id={`${uid}-f`} x="-1" y="-1" width="3" height="3">
            <feGaussianBlur stdDeviation="4" />
          </filter>
        </defs>
        <rect x={ml} y={mt} width={pw} height={ph} rx="14" fill="var(--plane)" />
        <rect x={ml} y={mt} width={pw} height={ph} rx="14" fill={`url(#${uid}-g)`} />
        {contours.map((k) => {
          const l = L + 0.3;
          const i = k / l;
          return (
            <g key={k} aria-hidden="true">
              <path d={contourPath(k)} fill="none" stroke="var(--text)" strokeOpacity="0.22" strokeDasharray="3 5" />
              {showLabels && i <= I + 0.3 && (
                <text x={X(i) + 6} y={Y(l) + 4} fontSize="11" fill="var(--text-2)">
                  {t('terrain.score', { n: k })}
                </text>
              )}
            </g>
          );
        })}
        <g aria-hidden="true" fontSize="11" fill="var(--text-3)">
          {Array.from({ length: I }, (_, n) => (
            <text key={`i${n}`} x={X(n + 1)} y={height - mb + 20} textAnchor="middle">
              {n + 1}
            </text>
          ))}
          {Array.from({ length: L }, (_, n) => (
            <text key={`l${n}`} x={ml - 14} y={Y(n + 1) + 4} textAnchor="middle">
              {n + 1}
            </text>
          ))}
          <text x={ml + pw / 2} y={height - 4} textAnchor="middle" fontSize="12" fill="var(--text-2)">
            {t('terrain.impact')}
          </text>
          <text transform={`translate(12 ${mt + ph / 2}) rotate(-90)`} textAnchor="middle" fontSize="12" fill="var(--text-2)">
            {t('terrain.likelihood')}
          </text>
        </g>
        {points.map((p) => {
          const [dx, dy] = offset(p);
          const x1 = X(p.impact) + dx;
          const y1 = Y(p.likelihood) + dy;
          const c = color(p.level);
          const moved = p.from && (p.from.impact !== p.impact || p.from.likelihood !== p.likelihood);
          const nearRight = x1 > ml + pw * 0.72;
          const dot = (
            <g>
              {moved && (
                <>
                  <line x1={X(p.from!.impact) + dx} y1={Y(p.from!.likelihood) + dy} x2={x1} y2={y1} stroke={c} strokeOpacity="0.55" strokeWidth="1.5" strokeDasharray="2 4" />
                  <circle cx={X(p.from!.impact) + dx} cy={Y(p.from!.likelihood) + dy} r="3.5" fill="none" stroke={c} strokeOpacity="0.7" strokeWidth="1.2" />
                </>
              )}
              <circle cx={x1} cy={y1} r={(p.count ? 13 : 7) + 5} fill={c} opacity="0.45" filter={`url(#${uid}-f)`} />
              <circle cx={x1} cy={y1} r={p.count ? 13 : 7} fill={c} stroke="var(--halo)" strokeWidth="2" />
              {p.count !== undefined && (
                <text x={x1} y={y1 + 4.5} textAnchor="middle" fontSize="12.5" fontWeight="700" fill="var(--halo)">
                  {p.count}
                </text>
              )}
              {showLabels && p.count === undefined && (
                <text
                  x={x1 + (nearRight ? -15 : 15)}
                  y={y1 + 4}
                  textAnchor={nearRight ? 'end' : 'start'}
                  fontSize="12.5"
                  fontWeight="600"
                  fill="var(--text)"
                  paintOrder="stroke"
                  stroke="var(--halo)"
                  strokeWidth="4"
                  strokeLinejoin="round"
                >
                  {p.label}
                </text>
              )}
            </g>
          );
          return p.href ? (
            <Link key={p.id} to={p.href} aria-label={p.label}>
              {dot}
            </Link>
          ) : (
            <g key={p.id} aria-hidden="true">
              {dot}
            </g>
          );
        })}
      </svg>
      <div className="visually-hidden">
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{t('terrain.risk')}</th>
            <th scope="col">{t('terrain.likelihood')}</th>
            <th scope="col">{t('terrain.impact')}</th>
            <th scope="col">{t('terrain.before')}</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.id}>
              <th scope="row">
                {p.label}
                {p.note ? `, ${p.note}` : ''}
              </th>
              <td>{p.likelihood}</td>
              <td>{p.impact}</td>
              <td>{p.from ? `${p.from.likelihood} × ${p.from.impact}` : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </figure>
  );
}
