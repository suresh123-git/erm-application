import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { Heatmap, Inbox, RiskOwnerDashboard } from '../api/models';
import { useHeatmap, useInbox, useMe, useMyTrend, useRiskOwnerDashboard } from '../api/queries';
import { useFormat, type Format } from '../lib/format';
import { usePermissions } from '../perm/permissions';
import { DataTable, type Column } from '../ui/DataTable';
import { Stat } from '../ui/Misc';
import { severityOf, severityRank } from '../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../ui/States';
import { Terrain, type TerrainPoint } from '../ui/Terrain';
import type { TFunction } from 'i18next';

interface Task {
  id: string;
  title: string;
  sub: string;
  due: string | null;
  action: string;
  to: string;
  urgent: boolean;
}

const pretty = (code: string) => code.replace(/[._]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** What needs the user, most urgent first: approvals, late or due-soon actions and issues, indicators outside limits. */
export function buildTasks(d: RiskOwnerDashboard | undefined, inbox: Inbox | undefined, f: Format, t: TFunction): Task[] {
  const tasks: Task[] = [];
  for (const a of inbox?.approvals ?? [])
    tasks.push({
      id: `ap-${a.stepId}`,
      title: t('home.approvalTitle', { step: pretty(a.stepCode) }),
      sub: [a.objectTitle ? `${pretty(a.objectType)}: ${a.objectTitle}` : pretty(a.objectType), a.onBehalfOf ? t('home.onBehalf') : ''].filter(Boolean).join(', '),
      due: a.slaDueAt ? a.slaDueAt.slice(0, 10) : null,
      action: t('home.approve'),
      to: '/work',
      urgent: !!a.escalatedAt,
    });
  for (const a of d?.actions ?? []) {
    const days = a.dueDate ? f.daysFromToday(a.dueDate) : null;
    if (days === null || days > 14) continue;
    tasks.push({ id: `ac-${a.id}`, title: a.title, sub: t('home.actionSub', { no: a.actionNo, pct: a.pctDone ?? 0 }), due: a.dueDate, action: t('home.update'), to: '/work', urgent: a.overdue });
  }
  for (const i of d?.issues ?? []) {
    if (!i.overdue) continue;
    tasks.push({ id: `is-${i.id}`, title: i.title, sub: t('home.issueSub', { no: i.issueNo }), due: i.dueDate, action: t('home.open'), to: '/events', urgent: true });
  }
  for (const k of d?.indicators ?? []) {
    if (k.status !== 'red' && k.status !== 'amber') continue;
    tasks.push({ id: `kr-${k.id}`, title: t('home.indicatorTitle', { name: k.name }), sub: t('home.indicatorSub', { code: k.code }), due: null, action: t('home.enter'), to: '/risks', urgent: k.status === 'red' });
  }
  const key = (x: Task) => (x.due ? f.daysFromToday(x.due) : 9999);
  return tasks.sort((a, b) => Number(b.urgent) - Number(a.urgent) || key(a) - key(b));
}

export function heatmapPoints(h: Heatmap | undefined, t: TFunction): TerrainPoint[] {
  return (h?.cells ?? []).map((c) => ({
    id: `${c.likelihood}-${c.impact}`,
    label: t('terrain.risks', { count: c.count }),
    likelihood: c.likelihood,
    impact: c.impact,
    level: severityOf(c.band),
    count: c.count,
    note: `${t('terrain.risks', { count: c.count })}, ${c.band}`,
  }));
}

function DueCell({ due, f }: { due: string | null; f: Format }) {
  const { t } = useTranslation();
  if (!due) return <span style={{ color: 'var(--text-2)' }}>{t('home.noDate')}</span>;
  const days = f.daysFromToday(due);
  if (days < 0) return <span style={{ color: 'var(--sev-high)', fontWeight: 600 }}>{t('home.late', { count: -days })}</span>;
  if (days === 0) return <span style={{ color: 'var(--sev-critical)', fontWeight: 600 }}>{t('home.today')}</span>;
  return <span className="num">{f.shortDate(due)}</span>;
}

export function HomePage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const me = useMe();
  const dash = useRiskOwnerDashboard();
  const inbox = useInbox();
  const canSeeRisks = perms.can('RISK', 'DISPLAY');
  const heat = useHeatmap('residual');
  const trend = useMyTrend(canSeeRisks);

  const first = me.data?.user.name.split(/\s+/)[0] ?? '';
  const h = f.hourOf();
  const greeting = t(h < 12 ? 'home.morning' : h < 17 ? 'home.afternoon' : 'home.evening', { name: first });

  if (dash.isError) return <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />;

  const d = dash.data;
  const tasks = buildTasks(d, inbox.data, f, t);
  const above = d?.risks.filter((r) => r.appetiteBreached).length ?? 0;
  const highOrWorse = d?.risks.filter((r) => severityRank(severityOf(r.residualBand)) >= 2).length ?? 0;
  const overdue = d?.actions.filter((a) => a.overdue).length ?? 0;
  const outside = d?.indicators.filter((k) => k.status === 'red' || k.status === 'amber').length ?? 0;
  const myId = me.data?.user.id;
  // Only when a month-end snapshot recorded owners: otherwise no trend rather than a guess.
  const was = trend.data?.risksOwned;
  const trendText =
    d && was != null && trend.data?.period
      ? d.risks.length === was
        ? t('home.trendSame', { date: f.shortDate(trend.data.period) })
        : t('home.trendDiff', { diff: `${d.risks.length > was ? '+' : '−'}${Math.abs(d.risks.length - was)}`, date: f.shortDate(trend.data.period) })
      : undefined;

  const columns: Column<Task>[] = [
    {
      key: 'task',
      header: t('home.task'),
      width: '58%',
      render: (x) => (
        <>
          <span style={{ fontWeight: 600 }}>{x.title}</span>
          <span className="t__sub">{x.sub}</span>
        </>
      ),
    },
    { key: 'due', header: t('home.due'), width: '22%', sortValue: (x) => (x.due ? f.daysFromToday(x.due) : null), render: (x) => <DueCell due={x.due} f={f} /> },
    {
      key: 'act',
      header: t('home.action'),
      hideHeader: true,
      align: 'end',
      render: (x) => (
        <Link to={x.to} className={`btn btn--small${x.urgent ? ' btn--primary' : ''}`} aria-label={`${x.action}: ${x.title}`}>
          {x.action}
        </Link>
      ),
    },
  ];

  return (
    <div style={{ display: 'grid', gap: 40 }}>
      <header style={{ display: 'grid', gap: 12 }}>
        <h1>{me.isPending ? <span className="skeleton" style={{ display: 'inline-block', height: 48, width: 420 }} /> : greeting}</h1>
        {d && (
          <p style={{ color: 'var(--text-2)', maxWidth: '62ch' }}>
            {t('home.summary', { count: tasks.length })}
            {above > 0 && t('home.aboveAppetite', { count: above })}
          </p>
        )}
      </header>

      {dash.isPending ? (
        <Loading lines={2} />
      ) : (
        <section className="stats" aria-label={t('home.statRisks')}>
          <Stat
            value={d!.risks.length}
            label={t('home.statRisks')}
            note={t('home.statRisksNote', { high: highOrWorse })}
            trend={trendText}
            to={canSeeRisks && myId ? `/risks?status=active&ownerId=${myId}&sort=residualScore&order=desc` : undefined}
            aria={t('home.statOpen', { value: d!.risks.length, label: t('home.statRisks'), where: t('home.inRegister') })}
          />
          <Stat
            value={d!.actions.length}
            label={t('home.statActions')}
            note={t('home.statActionsNote', { count: overdue })}
            tone={overdue ? 'high' : undefined}
            to={canSeeRisks ? '/risks/actions' : undefined}
            aria={t('home.statOpen', { value: d!.actions.length, label: t('home.statActions'), where: t('home.onActions') })}
          />
          <Stat
            value={outside}
            label={t('home.statIndicators')}
            note={t('home.statIndicatorsNote', { total: d!.indicators.length })}
            tone={outside ? 'critical' : undefined}
            to={canSeeRisks ? '/risks/indicators' : undefined}
            aria={t('home.statOpen', { value: outside, label: t('home.statIndicators'), where: t('home.onIndicators') })}
          />
          <Stat
            value={inbox.data?.approvals.length ?? d!.approvalsWaiting}
            label={t('home.statApprovals')}
            note={t('home.statApprovalsNote')}
            to="/work?tab=approvals"
            aria={t('home.statOpen', { value: inbox.data?.approvals.length ?? d!.approvalsWaiting, label: t('home.statApprovals'), where: t('home.inMyWork') })}
          />
        </section>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: canSeeRisks ? 'repeat(auto-fit, minmax(min(360px, 100%), 1fr))' : '1fr', gap: 40, alignItems: 'start' }}>
        <section aria-labelledby="needs-you">
          <div className="section-head">
            <h2 id="needs-you">{t('home.needsYou')}</h2>
          </div>
          <DataTable
            caption={t('home.needsYou')}
            columns={columns}
            rows={tasks}
            rowKey={(x) => x.id}
            loading={dash.isPending || inbox.isPending}
            empty={<Empty title={t('home.allClear')} body={t('home.allClearBody')} />}
          />
        </section>

        {canSeeRisks && (
          <section aria-labelledby="your-area">
            <div className="section-head">
              <h2 id="your-area">{t('home.yourArea')}</h2>
              <Link to="/risks">{t('home.openRegister')}</Link>
            </div>
            {heat.isPending ? (
              <Loading lines={4} />
            ) : heat.isError ? (
              <ErrorState error={heat.error} onRetry={() => void heat.refetch()} />
            ) : heat.data!.cells.length === 0 ? (
              <Empty title={t('home.terrainEmpty')} body={t('home.terrainEmptyBody')} />
            ) : (
              <>
                <Terrain
                  title={t('home.terrainTitle')}
                  points={heatmapPoints(heat.data, t)}
                  levels={{ likelihood: heat.data!.likelihoodLevels, impact: heat.data!.impactLevels }}
                  contours={[...heat.data!.bands].sort((a, b) => a.min - b.min).slice(1).map((b) => b.min).filter((n) => n > 1)}
                  width={560}
                  height={420}
                />
                <ul className="legend" aria-label={t('home.legend')}>
                  {(['critical', 'high', 'medium', 'low'] as const).map((k) => (
                    <li key={k}>
                      <span className={`legend__mark legend__mark--${k}`} aria-hidden="true" />
                      {t(`severity.${k}`)}
                    </li>
                  ))}
                </ul>
                <p className="field__hint" style={{ marginTop: 8 }}>
                  {t('home.terrainNote')} {heat.data!.unplotted > 0 && t('home.unplotted', { count: heat.data!.unplotted })}
                </p>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
