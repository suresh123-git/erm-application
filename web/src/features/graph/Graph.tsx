import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { ak, useBowtie, useConcentration, useRiskGraph, useRiskNeighbourhood } from '../../api/analytics-queries';
import type { BowtieItem, RelationKind, RiskGraph, Strength } from '../../api/models';
import { RiskSearch, type PickedRisk } from '../../forms/RiskSearch';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { ShareBar } from '../../ui/Charts';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { FormDialog, PageHeader, Section } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { forceLayout, hhiBand } from './layout';

const KINDS: RelationKind[] = ['causes', 'amplifies', 'correlates'];
const STRENGTHS: Strength[] = ['weak', 'moderate', 'strong'];
const W = 760;
const H = 460;
const bandVar = (b: string | null) => (b ? `var(--sev-${b.toLowerCase()})` : 'var(--text-2)');

/**
 * The network of risks: arrows for "causes" and "amplifies", plain lines for "correlates".
 * Each node is a link to the risk; the table below lists every link in words for screen readers
 * and for anyone who prefers a list.
 */
export function GraphView({ g, label }: { g: RiskGraph; label: string }) {
  const { t } = useTranslation();
  const pos = useMemo(
    () =>
      forceLayout(
        g.nodes.map((n) => n.id),
        g.edges.map((e) => ({ a: e.fromRiskId, b: e.toRiskId })),
        W,
        H,
        { centre: g.centre },
      ),
    [g],
  );
  const [focus, setFocus] = useState<string | null>(null);
  const maxInf = Math.max(1, ...g.nodes.map((n) => n.influence));
  const r = (inf: number) => 12 + 10 * (inf / maxInf);
  const near = (id: string) => !focus || id === focus || g.edges.some((e) => (e.fromRiskId === focus && e.toRiskId === id) || (e.toRiskId === focus && e.fromRiskId === id));
  return (
    <div className="graph">
      <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={label}>
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="graph__arrow" />
          </marker>
        </defs>
        {g.edges.map((e) => {
          const a = pos.get(e.fromRiskId);
          const b = pos.get(e.toRiskId);
          if (!a || !b) return null;
          const na = g.nodes.find((n) => n.id === e.fromRiskId);
          const nb = g.nodes.find((n) => n.id === e.toRiskId);
          const len = Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1);
          const ra = r(na?.influence ?? 0) + 2;
          const rb = r(nb?.influence ?? 0) + 4;
          const [x1, y1] = [a.x + ((b.x - a.x) / len) * ra, a.y + ((b.y - a.y) / len) * ra];
          const [x2, y2] = [b.x - ((b.x - a.x) / len) * rb, b.y - ((b.y - a.y) / len) * rb];
          const dim = focus && !(e.fromRiskId === focus || e.toRiskId === focus);
          return (
            <line
              key={`${e.fromRiskId}${e.toRiskId}${e.kind}`}
              className={`graph__edge graph__edge--${e.kind}${dim ? ' is-dim' : ''}`}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              strokeWidth={e.strength === 'strong' ? 3 : e.strength === 'moderate' ? 2 : 1.25}
              markerEnd={e.directed ? 'url(#arrow)' : undefined}
            />
          );
        })}
        {g.nodes.map((n) => {
          const p = pos.get(n.id)!;
          const centre = n.id === g.centre;
          return (
            // The link is the circle alone; the abbreviated number and title are drawn beside it, so the
            // link's accessible name (full number, title, rating) contains everything a sighted user reads on it.
            <g key={n.id} className={`graph__node${near(n.id) ? '' : ' is-dim'}`} onMouseEnter={() => setFocus(n.id)} onMouseLeave={() => setFocus(null)}>
              <Link
                to={`/risks/${n.id}`}
                aria-label={t('gr.nodeLabel', { risk: `${n.riskNo} ${n.title}`, band: n.residualBand ? t(`severity.${n.residualBand.toLowerCase()}`) : t('gr.unscored'), count: n.influence })}
                onFocus={() => setFocus(n.id)}
                onBlur={() => setFocus(null)}
              >
                <circle cx={p.x} cy={p.y} r={r(n.influence)} className={centre ? 'graph__dot is-centre' : 'graph__dot'} style={{ stroke: bandVar(n.residualBand) }} />
              </Link>
              <text x={p.x} y={p.y} className="graph__no" textAnchor="middle" dominantBaseline="central" aria-hidden="true">
                {n.riskNo.replace(/^R-0*/, '')}
              </text>
              <text x={p.x} y={p.y + r(n.influence) + 14} className="graph__label" textAnchor="middle" aria-hidden="true">
                {n.title.length > 34 ? `${n.title.slice(0, 32)}…` : n.title}
              </text>
            </g>
          );
        })}
      </svg>
      <ul className="graph__key" aria-label={t('gr.key')}>
        {KINDS.map((k) => (
          <li key={k}>
            <svg width="36" height="10" aria-hidden="true">
              <line x1="2" y1="5" x2="34" y2="5" className={`graph__edge graph__edge--${k}`} strokeWidth={2} />
            </svg>
            {t(`gr.kind.${k}`)}
          </li>
        ))}
        <li>{t('gr.keySize')}</li>
        <li>{t('gr.keyRing')}</li>
      </ul>
    </div>
  );
}

function RelationsTable({ g, canChange, invalidate }: { g: RiskGraph; canChange: boolean; invalidate: readonly (readonly string[])[] }) {
  const { t } = useTranslation();
  const node = new Map(g.nodes.map((n) => [n.id, n]));
  const del = useApiMutation({
    fn: async (e: { fromRiskId: string; toRiskId: string; kind: RelationKind }) => data(await api.DELETE('/v1/risk-relations', { body: e as never })),
    invalidate: invalidate as never,
    success: t('gr.removed'),
  });
  const name = (id: string) => {
    const n = node.get(id);
    return n ? (
      <Link to={`/risks/${id}`}>
        <span className="num">{n.riskNo}</span> {n.title}
      </Link>
    ) : (
      t('gr.hiddenRisk')
    );
  };
  if (!g.edges.length) return <p className="muted">{t('gr.noLinks')}</p>;
  return (
    <div className="table-wrap">
      <table className="t">
        <caption className="visually-hidden">{t('gr.links')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('gr.from')}</th>
            <th scope="col">{t('gr.how')}</th>
            <th scope="col">{t('gr.to')}</th>
            <th scope="col">{t('gr.strength')}</th>
            {canChange && (
              <th scope="col">
                <span className="visually-hidden">{t('gr.remove')}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {g.edges.map((e) => (
            <tr key={`${e.fromRiskId}${e.toRiskId}${e.kind}`}>
              <td>{name(e.fromRiskId)}</td>
              <td>
                {t(`gr.kind.${e.kind}`)}
                {e.note && <span className="t__sub">{e.note}</span>}
              </td>
              <td>{name(e.toRiskId)}</td>
              <td>{t(`gr.strengthOf.${e.strength}`)}</td>
              {canChange && (
                <td>
                  <Button
                    size="small"
                    variant="quiet"
                    busy={del.isPending && del.variables?.fromRiskId === e.fromRiskId && del.variables?.toRiskId === e.toRiskId}
                    aria-label={t('gr.removeLink', { from: node.get(e.fromRiskId)?.riskNo ?? '', to: node.get(e.toRiskId)?.riskNo ?? '' })}
                    onClick={() => del.mutate({ fromRiskId: e.fromRiskId, toRiskId: e.toRiskId, kind: e.kind })}
                  >
                    {t('gr.remove')}
                  </Button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RelationDialog({ from: fixed, onClose, invalidate }: { from?: PickedRisk; onClose: () => void; invalidate: readonly (readonly string[])[] }) {
  const { t } = useTranslation();
  const [from, setFrom] = useState<PickedRisk | null>(fixed ?? null);
  const [to, setTo] = useState<PickedRisk | null>(null);
  const [kind, setKind] = useState<RelationKind>('causes');
  const [strength, setStrength] = useState<Strength>('moderate');
  const [note, setNote] = useState('');
  const [shown, setShown] = useState(false);
  const m = useApiMutation({
    fn: async () => data(await api.PUT('/v1/risk-relations', { body: { fromRiskId: from!.id, toRiskId: to!.id, kind, strength, note: note.trim() || undefined } as never })),
    invalidate: invalidate as never,
    success: t('gr.linked'),
    onDone: onClose,
  });
  const loop = m.problem?.code === 'causal_loop';
  return (
    <FormDialog
      open
      title={t('gr.addLink')}
      description={t('gr.addLinkIntro')}
      submitLabel={t('gr.saveLink')}
      busy={m.isPending}
      error={loop ? `${m.formError} ${t('gr.loopHint')}` : m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (from && to && from.id !== to.id) m.mutate(undefined);
      }}
    >
      {fixed ? (
        <p style={{ margin: 0 }}>{t('gr.fromFixed', { risk: fixed.label })}</p>
      ) : (
        <RiskSearch label={t('gr.from')} value={from} onChange={setFrom} error={shown && !from ? t('gr.err.from') : undefined} />
      )}
      <div className="form-row">
        <SelectField
          label={t('gr.how')}
          value={kind}
          onChange={(e) => setKind(e.target.value as RelationKind)}
          options={KINDS.map((k) => ({ value: k, label: t(`gr.kind.${k}`) }))}
          hint={t(`gr.kindHint.${kind}`)}
        />
        <SelectField
          label={t('gr.strength')}
          value={strength}
          onChange={(e) => setStrength(e.target.value as Strength)}
          options={STRENGTHS.map((k) => ({ value: k, label: t(`gr.strengthOf.${k}`) }))}
        />
      </div>
      <RiskSearch label={t('gr.to')} value={to} onChange={setTo} exclude={from ? [from.id] : []} error={shown && !to ? t('gr.err.to') : undefined} />
      <TextAreaField label={t('gr.note')} rows={2} value={note} onChange={(e) => setNote(e.target.value)} hint={t('gr.noteHint')} />
    </FormDialog>
  );
}

/** UAN-02: how risks lead to and feed each other across the organisation. */
export function GraphPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  const g = useRiskGraph();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <PageHeader
        title={t('gr.title')}
        intro={t('gr.intro')}
        actions={
          p.can('RISK', 'CHANGE') && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              {t('gr.addLink')}
            </Button>
          )
        }
      />
      {g.isPending ? (
        <Loading />
      ) : g.isError ? (
        <ErrorState error={g.error} onRetry={() => void g.refetch()} />
      ) : g.data.nodes.length === 0 ? (
        <Empty title={t('gr.empty')} body={t('gr.emptyBody')} />
      ) : (
        <>
          {g.data.hiddenNodes > 0 && <Banner>{t('gr.hidden', { count: g.data.hiddenNodes })}</Banner>}
          <div className="panel" style={{ marginBottom: 'var(--space-6)' }}>
            <GraphView g={g.data} label={t('gr.title')} />
          </div>
          <Section title={t('gr.links')}>
            <RelationsTable g={g.data} canChange={p.can('RISK', 'CHANGE')} invalidate={[ak.graph]} />
          </Section>
          <Section title={t('gr.mostConnected')}>
            <ol className="prose">
              {[...g.data.nodes]
                .filter((n) => n.influence > 0)
                .sort((a, b) => b.influence - a.influence)
                .slice(0, 5)
                .map((n) => (
                  <li key={n.id}>
                    <Link to={`/risks/${n.id}`}>{`${n.riskNo} ${n.title}`}</Link> — {t('gr.influence', { count: n.influence })}
                  </li>
                ))}
            </ol>
          </Section>
        </>
      )}
      {adding && <RelationDialog onClose={() => setAdding(false)} invalidate={[ak.graph]} />}
    </>
  );
}

/** UAN-05: where many risks rest on the same control, supplier or system. */
export function ConcentrationPage() {
  const { t } = useTranslation();
  const c = useConcentration();
  if (c.isPending) return <Loading />;
  if (c.isError) return <ErrorState error={c.error} onRetry={() => void c.refetch()} />;
  const { controls, vendors, assets } = c.data;
  const spof = controls.items.filter((i) => i.singlePointOfFailure).length;
  const head = (group: { hhi: number }) => (
    <p className="small muted" style={{ marginTop: 0 }}>
      {t('cn.summary', { hhi: Math.round(group.hhi).toLocaleString('en-IN'), band: t(`cn.band.${hhiBand(group.hhi)}`) })}
    </p>
  );
  return (
    <>
      <PageHeader title={t('cn.title')} intro={t('cn.intro')} />
      <div className="stats">
        <Stat value={String(spof)} label={t('cn.spof')} tone={spof ? 'high' : undefined} note={t('cn.spofNote')} />
        <Stat value={Math.round(controls.hhi).toLocaleString('en-IN')} label={t('cn.controlsHhi')} note={t(`cn.band.${hhiBand(controls.hhi)}`)} />
        <Stat value={Math.round(vendors.hhi).toLocaleString('en-IN')} label={t('cn.vendorsHhi')} note={t(`cn.band.${hhiBand(vendors.hhi)}`)} />
        <Stat value={Math.round(assets.hhi).toLocaleString('en-IN')} label={t('cn.assetsHhi')} note={t(`cn.band.${hhiBand(assets.hhi)}`)} />
      </div>
      <Section title={t('cn.controls')}>
        {head(controls)}
        {controls.items.length === 0 ? (
          <p className="muted">{t('cn.none')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('cn.controls')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('cn.control')}</th>
                  <th scope="col" className="num">
                    {t('cn.risks')}
                  </th>
                  <th scope="col" className="num">
                    {t('cn.highRisks')}
                  </th>
                  <th scope="col">{t('cn.share')}</th>
                  <th scope="col">{t('cn.lastTest')}</th>
                </tr>
              </thead>
              <tbody>
                {controls.items.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <Link to={`/controls/${i.id}`}>{i.title}</Link>
                      <span className="t__sub">
                        <span className="num">{i.ref}</span>
                        {i.keyControl && ` · ${t('cn.key')}`}
                      </span>
                      {i.singlePointOfFailure && <span className="tag tag-late">{t('cn.spofTag')}</span>}
                    </td>
                    <td className="num">{i.risks}</td>
                    <td className="num">{i.highRisks}</td>
                    <td>
                      <ShareBar pct={i.share} label={`${Math.round(i.share)}%`} />
                    </td>
                    <td>{i.lastResult ? t(`cn.result.${i.lastResult}`, { defaultValue: i.lastResult }) : <span className="muted">{t('cn.notTested')}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section title={t('cn.vendors')}>
        {head(vendors)}
        {vendors.items.length === 0 ? (
          <p className="muted">{t('cn.none')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('cn.vendors')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('cn.vendor')}</th>
                  <th scope="col">{t('cn.tier')}</th>
                  <th scope="col" className="num">
                    {t('cn.risks')}
                  </th>
                  <th scope="col" className="num">
                    {t('cn.criticalProcesses')}
                  </th>
                  <th scope="col">{t('cn.share')}</th>
                </tr>
              </thead>
              <tbody>
                {vendors.items.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <Link to={`/vendors/${i.id}`}>{i.title}</Link>
                      <span className="t__sub num">{i.ref}</span>
                    </td>
                    <td>{t(`cn.tierOf.${i.tier}`, { defaultValue: i.tier })}</td>
                    <td className="num">{i.risks}</td>
                    <td className="num">{i.criticalProcesses}</td>
                    <td>
                      <ShareBar pct={i.share} label={`${Math.round(i.share)}%`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section title={t('cn.assets')}>
        {head(assets)}
        {assets.items.length === 0 ? (
          <p className="muted">{t('cn.none')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('cn.assets')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('cn.asset')}</th>
                  <th scope="col" className="num">
                    {t('cn.risks')}
                  </th>
                  <th scope="col" className="num">
                    {t('cn.criticalProcesses')}
                  </th>
                  <th scope="col" className="num">
                    {t('cn.openFindings')}
                  </th>
                  <th scope="col">{t('cn.share')}</th>
                </tr>
              </thead>
              <tbody>
                {assets.items.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <Link to={`/cyber/assets/${i.id}`}>{i.title}</Link>
                      <span className="t__sub num">{i.ref}</span>
                    </td>
                    <td className="num">{i.risks}</td>
                    <td className="num">{i.criticalProcesses}</td>
                    <td className="num">{i.openFindings}</td>
                    <td>
                      <ShareBar pct={i.share} label={`${Math.round(i.share)}%`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- risk tabs

/** The risk page's "Related risks" tab: two steps out from this risk, and a way to add a link. */
export function RelatedRisksTab({ risk }: { risk: { id: string; riskNo: string; title: string } }) {
  const { t } = useTranslation();
  const p = usePermissions();
  const g = useRiskNeighbourhood(risk.id);
  const [adding, setAdding] = useState(false);
  const inv = [ak.hood(risk.id), ak.graph, ak.bowtie(risk.id)];
  return (
    <Section
      title={t('gr.related')}
      actions={
        p.can('RISK', 'CHANGE') && (
          <Button size="small" onClick={() => setAdding(true)}>
            {t('gr.addLink')}
          </Button>
        )
      }
    >
      {g.isPending ? (
        <Loading lines={2} />
      ) : g.isError ? (
        <ErrorState error={g.error} onRetry={() => void g.refetch()} />
      ) : g.data.edges.length === 0 ? (
        <p className="muted">{t('gr.noRelated')}</p>
      ) : (
        <>
          <GraphView g={g.data} label={t('gr.relatedTo', { risk: risk.riskNo })} />
          <RelationsTable g={g.data} canChange={p.can('RISK', 'CHANGE')} invalidate={inv} />
        </>
      )}
      {adding && <RelationDialog from={{ id: risk.id, label: `${risk.riskNo} ${risk.title}` }} onClose={() => setAdding(false)} invalidate={inv} />}
    </Section>
  );
}

function BowtieDialog({
  riskId,
  item,
  side: initialSide,
  controls,
  onClose,
}: {
  riskId: string;
  item?: BowtieItem;
  side?: 'cause' | 'consequence';
  controls: { controlId: string; controlNo: string; title: string }[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [side, setSide] = useState<'cause' | 'consequence'>(item?.side ?? initialSide ?? 'cause');
  const [title, setTitle] = useState(item?.title ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [chosen, setChosen] = useState<string[]>(item?.barriers.map((b) => b.controlId) ?? []);
  const [shown, setShown] = useState(false);
  const titleErr = title.trim().length < 3 ? t('bt.err.title') : undefined;
  const inv = [ak.bowtie(riskId)];
  const m = useApiMutation({
    fn: async () => {
      const body = { title: title.trim(), description: description.trim() || undefined, controlIds: chosen };
      return item
        ? data(await api.PATCH('/v1/bowtie-items/{id}', { params: { path: { id: item.id } }, body: body as never }))
        : data(await api.POST('/v1/risks/{id}/bowtie/items', { params: { path: { id: riskId } }, body: { ...body, side, sortOrder: 99 } as never }));
    },
    invalidate: inv,
    success: t('bt.saved'),
    onDone: onClose,
  });
  const del = useApiMutation({ fn: async () => data(await api.DELETE('/v1/bowtie-items/{id}', { params: { path: { id: item!.id } } })), invalidate: inv, success: t('bt.deleted'), onDone: onClose });
  return (
    <FormDialog
      open
      title={item ? t('bt.edit') : side === 'cause' ? t('bt.addCause') : t('bt.addConsequence')}
      description={t(`bt.intro.${side}`)}
      submitLabel={t('bt.save')}
      busy={m.isPending}
      error={m.formError ?? del.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!titleErr) m.mutate(undefined);
      }}
    >
      {!item && (
        <SelectField
          label={t('bt.side')}
          value={side}
          onChange={(e) => setSide(e.target.value as 'cause' | 'consequence')}
          options={(['cause', 'consequence'] as const).map((s) => ({ value: s, label: t(`bt.sideOf.${s}`) }))}
        />
      )}
      <TextField label={t('bt.itemTitle')} required value={title} onChange={(e) => setTitle(e.target.value)} error={shown ? titleErr : undefined} />
      <TextAreaField label={t('bt.description')} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      <fieldset className="checks">
        <legend>{side === 'cause' ? t('bt.preventive') : t('bt.mitigating')}</legend>
        {controls.length === 0 ? (
          <p className="small muted" style={{ margin: 0 }}>
            {t('bt.noControls')}
          </p>
        ) : (
          controls.map((c) => (
            <CheckboxField
              key={c.controlId}
              label={`${c.controlNo} ${c.title}`}
              checked={chosen.includes(c.controlId)}
              onChange={(e) => setChosen(e.target.checked ? [...chosen, c.controlId] : chosen.filter((x) => x !== c.controlId))}
            />
          ))
        )}
      </fieldset>
      {item && (
        <div className="form-actions">
          <Button variant="danger" size="small" busy={del.isPending} onClick={() => del.mutate(undefined)}>
            {t('bt.delete')}
          </Button>
        </div>
      )}
    </FormDialog>
  );
}

function BowtieColumn({ items, side, canChange, onEdit }: { items: BowtieItem[]; side: 'cause' | 'consequence'; canChange: boolean; onEdit: (i: BowtieItem) => void }) {
  const { t } = useTranslation();
  return (
    <div className={`bowtie__col bowtie__col--${side}`}>
      <h3 className="sub-head">{side === 'cause' ? t('bt.causes') : t('bt.consequences')}</h3>
      {items.length === 0 ? (
        <p className="muted small">{side === 'cause' ? t('bt.noCauses') : t('bt.noConsequences')}</p>
      ) : (
        <ul className="plain bowtie__items">
          {items.map((i) => (
            <li key={i.id} className={`bowtie__item${i.gap ? ' has-gap' : ''}`}>
              <div className="bowtie__item-head">
                <b>{i.title}</b>
                {canChange && (
                  <Button size="small" variant="quiet" onClick={() => onEdit(i)} aria-label={t('bt.editItem', { title: i.title })}>
                    {t('bt.editShort')}
                  </Button>
                )}
              </div>
              {i.description && <p className="small muted">{i.description}</p>}
              {i.barriers.length > 0 ? (
                <ul className="plain bowtie__barriers" aria-label={side === 'cause' ? t('bt.preventive') : t('bt.mitigating')}>
                  {i.barriers.map((b) => (
                    <li key={b.controlId}>
                      <Link to={`/controls/${b.controlId}`}>
                        <span className="num">{b.controlNo}</span> {b.title}
                      </Link>
                      <span className={`bowtie__result bowtie__result--${b.lastResult ?? 'none'}`}>
                        {b.lastResult ? t(`cn.result.${b.lastResult}`, { defaultValue: b.lastResult }) : t('cn.notTested')}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {i.gap && <span className="tag tag-late">{t(`bt.gap.${i.gap}`)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The risk page's "Bow-tie" tab: causes and barriers on the left, consequences on the right. */
export function BowtieTab({ risk }: { risk: { id: string; riskNo: string; title: string; residualBand?: string | null } }) {
  const { t } = useTranslation();
  const p = usePermissions();
  const b = useBowtie(risk.id);
  const [dialog, setDialog] = useState<{ item?: BowtieItem; side?: 'cause' | 'consequence' } | null>(null);
  if (b.isPending) return <Loading lines={3} />;
  if (b.isError) return <ErrorState error={b.error} onRetry={() => void b.refetch()} />;
  const bt = b.data;
  const canChange = p.can('RISK', 'CHANGE');
  const linked = [
    ...new Map([...bt.causes, ...bt.consequences].flatMap((i) => i.barriers).map((x) => [x.controlId, { controlId: x.controlId, controlNo: x.controlNo, title: x.title }])).values(),
    ...bt.unplacedControls,
  ];
  return (
    <Section
      title={t('bt.title')}
      actions={
        canChange && (
          <div className="form-actions" style={{ margin: 0 }}>
            <Button size="small" onClick={() => setDialog({ side: 'cause' })}>
              {t('bt.addCause')}
            </Button>
            <Button size="small" onClick={() => setDialog({ side: 'consequence' })}>
              {t('bt.addConsequence')}
            </Button>
          </div>
        )
      }
    >
      {bt.gaps.length > 0 && <Banner>{t('bt.gapsBanner', { count: bt.gaps.length })}</Banner>}
      <div className="bowtie">
        <BowtieColumn items={bt.causes} side="cause" canChange={canChange} onEdit={(item) => setDialog({ item })} />
        <div className="bowtie__centre">
          <span className="bowtie__event">
            <span className="num">{bt.risk.riskNo}</span>
            <b>{bt.risk.title}</b>
            {risk.residualBand && <SeverityChip band={risk.residualBand} />}
          </span>
        </div>
        <BowtieColumn items={bt.consequences} side="consequence" canChange={canChange} onEdit={(item) => setDialog({ item })} />
      </div>
      <div className="bowtie__extras">
        {bt.unplacedControls.length > 0 && (
          <div>
            <h3 className="sub-head">{t('bt.unplaced')}</h3>
            <p className="small muted">{t('bt.unplacedHint')}</p>
            <ul className="plain rows">
              {bt.unplacedControls.map((c) => (
                <li key={c.controlId}>
                  <Link to={`/controls/${c.controlId}`}>
                    <span className="num">{c.controlNo}</span> {c.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        {(bt.upstreamRisks.length > 0 || bt.downstreamRisks.length > 0) && (
          <div>
            <h3 className="sub-head">{t('bt.linkedRisks')}</h3>
            <ul className="plain rows">
              {bt.upstreamRisks.map((r) => (
                <li key={`u${r.id}`}>
                  {t('bt.upstream', { how: t(`gr.kind.${r.kind}`) })} <Link to={`/risks/${r.id}`}>{`${r.riskNo} ${r.title}`}</Link>
                </li>
              ))}
              {bt.downstreamRisks.map((r) => (
                <li key={`d${r.id}`}>
                  {t('bt.downstream', { how: t(`gr.kind.${r.kind}`) })} <Link to={`/risks/${r.id}`}>{`${r.riskNo} ${r.title}`}</Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        {bt.indicators.length > 0 && (
          <div>
            <h3 className="sub-head">{t('bt.indicators')}</h3>
            <ul className="plain rows">
              {bt.indicators.map((k) => (
                <li key={k.id}>
                  <span>
                    {k.name}
                    <span className="t__sub">
                      <span className="num">{k.code}</span>
                      {k.latestStatus && ` · ${t(`bt.kri.${k.latestStatus}`, { defaultValue: k.latestStatus })}`}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {dialog && <BowtieDialog riskId={risk.id} item={dialog.item} side={dialog.side} controls={linked} onClose={() => setDialog(null)} />}
    </Section>
  );
}
