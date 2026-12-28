import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { aik, useAiSettings, useEmergingRisks, useSuggestion, useSuggestions } from '../../api/ai-queries';
import { useCategories } from '../../api/admin-queries';
import { api, data } from '../../api/client';
import type { AiTask, Suggestion, SuggestionTarget } from '../../api/models';
import { usePeopleNames } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { TextAreaField } from '../../ui/Field';
import { FormDialog } from '../../ui/Page';
import { Loading } from '../../ui/States';

/** Who may accept a suggestion, by what it would change: the same rights the API checks. */
export const ACCEPT_RIGHT: Record<SuggestionTarget, [string, string]> = {
  RISK: ['RISK', 'CHANGE'],
  CONTROL: ['COMPLIANCE', 'CHANGE'],
  DOCUMENT: ['EVIDENCE', 'UPLOAD'],
  REG_CHANGE: ['REG_CHANGE', 'REVIEW'],
  SIGNAL: ['EMERGING_RISK', 'CHANGE'],
  REPORT: ['REPORT', 'DISPLAY'],
  ENGAGEMENT: ['AUDIT', 'REVIEW'],
};

/** Suggestions made of several items, where the person picks which to accept, and the key of each. */
export const LIST_KINDS: Partial<Record<AiTask, { list: string; key: string }>> = {
  duplicate_risks: { list: 'duplicates', key: 'riskId' },
  control_requirements: { list: 'matches', key: 'requirementId' },
  evidence_extraction: { list: 'fields', key: 'name' },
  reg_impact: { list: 'impacts', key: 'requirementId' },
};

export const itemsOf = (s: Pick<Suggestion, 'kind' | 'payload'>): { key: string; item: Record<string, any> }[] => {
  const l = LIST_KINDS[s.kind];
  return l ? ((s.payload[l.list] as Record<string, any>[] | undefined) ?? []).map((item) => ({ key: String(item[l.key]), item })) : [];
};

/** What a suggestion would apply, in words: a quote shown as marked text, located in its source. */
function Quote({ text, where }: { text: string; where?: string }) {
  return (
    <blockquote className="ai-quote">
      <mark>{text}</mark>
      {where && <span className="t__sub">{where}</span>}
    </blockquote>
  );
}

function ItemBody({ s, item }: { s: Suggestion; item: Record<string, any> }) {
  const { t } = useTranslation();
  switch (s.kind) {
    case 'duplicate_risks':
      return (
        <>
          <Link to={`/risks/${item.riskId}`}>
            <span className="num">{item.riskNo}</span> {item.title}
          </Link>
          <span className="t__sub">{item.reason}</span>
        </>
      );
    case 'control_requirements':
      return (
        <>
          <span>
            <span className="num">{item.ref}</span> {item.title}
          </span>
          <span className="t__sub">
            {t(`ai.coverage.${item.coverage}`)} · {item.rationale}
          </span>
        </>
      );
    case 'reg_impact':
      return (
        <>
          <span>
            <span className="num">{item.ref}</span> {item.title}
          </span>
          <span className="t__sub">
            {item.framework} · {item.reason}
          </span>
        </>
      );
    case 'evidence_extraction':
      return (
        <>
          <span>
            <b>{t('ai.fieldIs', { name: item.name.replace(/_/g, ' ') })}</b> {item.value}
          </span>
          <Quote text={item.quote} where={t('ai.foundAt', { start: item.start, end: item.end, version: s.payload.version })} />
        </>
      );
    default:
      return null;
  }
}

function Body({ s, text, setText }: { s: Suggestion; text: string; setText: (v: string) => void }) {
  const { t } = useTranslation();
  const cats = useCategories();
  // Only signal tags name an emerging risk; others mustn't ask for a list the person may not see.
  const er = useEmergingRisks(s.kind === 'signal_tags');
  const p = s.payload;
  const cat = (id?: string | null) => cats.data?.find((c) => c.id === id)?.name ?? (id ? '—' : t('ai.none'));
  switch (s.kind) {
    case 'risk_category':
      return <p className="prose">{p.unchanged ? t('ai.categoryUnchanged', { name: p.name }) : t('ai.categoryChange', { from: cat(p.current), to: p.name })}</p>;
    case 'narrative':
      return (
        <>
          <dl className="ai-facts" aria-label={t('ai.factsUsed')}>
            {Object.entries((p.facts ?? {}) as Record<string, unknown>).map(([k, v]) => (
              <div key={k}>
                <dt>
                  {k
                    .replace(/_/g, ' ')
                    .replace(/([a-z])([A-Z])/g, '$1 $2')
                    .toLowerCase()}
                </dt>
                <dd className="num">{String(v)}</dd>
              </div>
            ))}
          </dl>
          {s.status === 'pending' ? (
            <TextAreaField label={t('ai.draft')} rows={5} value={text} onChange={(e) => setText(e.target.value)} hint={t('ai.draftHint', { audience: p.audience })} />
          ) : (
            <p className="prose">{String((s.applied as { text?: string } | null)?.text ?? p.text)}</p>
          )}
        </>
      );
    case 'reg_summary':
      return (
        <>
          <p className="prose">{p.summary}</p>
          {(p.obligations as { text: string; quote: string }[] | undefined)?.length ? (
            <>
              <h4 className="sub-head">{t('ai.obligations')}</h4>
              {(p.obligations as { text: string; quote: string }[]).map((o, i) => (
                <Quote key={i} text={o.quote} />
              ))}
            </>
          ) : null}
          <p className="small muted">{p.effectiveDate ? t('ai.effective', { date: p.effectiveDate }) : t('ai.noEffective')}</p>
        </>
      );
    case 'signal_tags': {
      const e = er.data?.find((x) => x.id === p.emergingRiskId);
      return (
        <p className="prose">
          {t('ai.tagAs', {
            risk: e ? `${e.erNo} ${e.title}` : t('ai.noEmerging'),
            category: cat(p.categoryId),
            trend: p.trend ? t(`er.trend.${p.trend}`) : t('ai.none'),
          })}
        </p>
      );
    }
    default:
      return null;
  }
}

/**
 * One AI suggestion: what it proposes and the evidence for it, marked as coming from AI, with
 * accept and reject for those who could make the change themselves. Nothing changes until a
 * person accepts, and accepting goes through the same rights as doing it by hand (ADR-115).
 */
export function SuggestionCard({ s: row, orgUnitId, invalidate = [], onDecided }: { s: Suggestion; orgUnitId?: string | null; invalidate?: readonly (readonly unknown[])[]; onDecided?: () => void }) {
  // Lists leave out what was applied; an accepted narrative loads it, so the card shows the text as accepted.
  const detail = useSuggestion(row.kind === 'narrative' && row.status === 'accepted' && row.applied === undefined ? row.id : '');
  const s: Suggestion = detail.data ?? row;
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const names = usePeopleNames([s.requestedBy, s.decidedBy ?? ''].filter(Boolean));
  const items = useMemo(() => itemsOf(s), [s]);
  const [picked, setPicked] = useState<string[]>(() => items.map((i) => i.key));
  const [text, setText] = useState<string>(s.kind === 'narrative' ? String(s.payload.text ?? '') : '');
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [right0, right1] = ACCEPT_RIGHT[s.targetType];
  const canDecide = orgUnitId === undefined ? p.can(right0, right1) : p.canAt(right0, right1, orgUnitId);
  const inv = [aik.suggestions, ...invalidate];
  const decide = useApiMutation({
    fn: async (body: Record<string, unknown>) => data<Suggestion>(await api.POST('/v1/ai/suggestions/{id}/decision', { params: { path: { id: s.id } }, body: body as never })),
    invalidate: inv as never,
    success: (r) => (r.status === 'accepted' ? t('ai.accepted') : t('ai.rejected')),
    onDone: () => {
      setRejecting(false);
      onDecided?.();
    },
  });
  const list = LIST_KINDS[s.kind];
  const empty = !!list && items.length === 0;
  const narrativeBad = s.kind === 'narrative' && text.trim().length < 20;
  const accept = () => {
    const body: Record<string, unknown> = { decision: 'accept' };
    if (list && picked.length !== items.length) body.selected = picked;
    if (s.kind === 'narrative' && text.trim() !== String(s.payload.text ?? '').trim()) body.editedText = text.trim();
    decide.mutate(body);
  };
  const warnings = (s.applied as { numbersNotInFacts?: string[] } | null | undefined)?.numbersNotInFacts;
  return (
    <article className={`ai-card ai-card--${s.status}`} aria-labelledby={`ai-${s.id}`}>
      <header className="ai-card__head">
        <span className="ai-badge">{t('ai.badge')}</span>
        <h3 id={`ai-${s.id}`} className="ai-card__title">
          {t(`ai.kind.${s.kind}`)}
        </h3>
        <span className="ai-card__state">{t(`ai.status.${s.status}`)}</span>
      </header>
      <Body s={s} text={text} setText={setText} />
      {list &&
        (empty ? (
          <p className="muted">{t(`ai.empty.${s.kind}`)}</p>
        ) : s.status === 'pending' && canDecide ? (
          <fieldset className="checks ai-items">
            <legend className="visually-hidden">{t('ai.choose')}</legend>
            {items.map(({ key, item }) => (
              <div key={key} className="ai-item">
                <input
                  type="checkbox"
                  className="ai-item__check"
                  aria-label={t('ai.include', { what: item.riskNo ?? item.ref ?? item.name?.replace(/_/g, ' ') ?? key })}
                  checked={picked.includes(key)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, key] : picked.filter((k) => k !== key))}
                />
                <div className="ai-item__body">
                  <ItemBody s={s} item={item} />
                </div>
              </div>
            ))}
          </fieldset>
        ) : (
          <ul className="plain ai-items">
            {items.map(({ key, item }) => (
              <li key={key} className="ai-item">
                <div className="ai-item__body">
                  <ItemBody s={s} item={item} />
                </div>
              </li>
            ))}
          </ul>
        ))}
      {s.kind === 'evidence_extraction' && (s.payload.missing as string[] | undefined)?.length ? (
        <p className="small muted">{t('ai.missing', { fields: (s.payload.missing as string[]).map((m) => m.replace(/_/g, ' ')).join(', ') })}</p>
      ) : null}
      {s.rationale && s.kind !== 'signal_tags' && <p className="small">{t('ai.why', { why: s.rationale })}</p>}
      <p className="small muted ai-card__meta">
        {s.confidence !== null && `${t('ai.confidence', { pct: Math.round(s.confidence * 100) })} · `}
        {t('ai.askedBy', { who: names(s.requestedBy), when: f.dateTime(s.createdAt) })}
        {s.decidedBy && ` · ${t(s.status === 'accepted' ? 'ai.acceptedBy' : 'ai.rejectedBy', { who: names(s.decidedBy) })}`}
        {s.callId && p.can('AI', 'LOGS') && (
          <>
            {' · '}
            <Link to={`/admin/ai/calls/${s.callId}`}>{t('ai.howMade')}</Link>
          </>
        )}
      </p>
      {warnings && warnings.length > 0 && <p className="form-error">{t('ai.numbersWarning', { numbers: warnings.join(', ') })}</p>}
      {decide.formError && (
        <p className="form-error" role="alert">
          {decide.formError}
        </p>
      )}
      {s.status === 'pending' && canDecide && (
        <div className="form-actions">
          {!empty && (
            <Button variant="primary" size="small" busy={decide.isPending && decide.variables?.decision === 'accept'} disabled={(!!list && picked.length === 0) || narrativeBad} onClick={accept}>
              {list && picked.length < items.length ? t('ai.acceptN', { count: picked.length }) : t('ai.accept')}
            </Button>
          )}
          <Button size="small" variant="quiet" onClick={() => setRejecting(true)}>
            {empty ? t('ai.dismiss') : t('ai.reject')}
          </Button>
        </div>
      )}
      {rejecting && (
        <FormDialog
          open
          title={t('ai.rejectTitle')}
          description={t('ai.rejectIntro')}
          submitLabel={empty ? t('ai.dismiss') : t('ai.reject')}
          busy={decide.isPending}
          error={decide.formError}
          onClose={() => setRejecting(false)}
          onSubmit={() => decide.mutate({ decision: 'reject', ...(note.trim() ? { note: note.trim() } : {}) })}
        >
          <TextAreaField label={t('ai.rejectNote')} rows={3} value={note} onChange={(e) => setNote(e.target.value)} hint={t('ai.rejectNoteHint')} />
        </FormDialog>
      )}
    </article>
  );
}

/** Whether a task can be asked for: AI is on for the workspace and the task isn't switched off. */
export function useAiAvailable(task: AiTask) {
  const s = useAiSettings();
  return { ready: !s.isPending, on: !!s.data?.enabled && !!s.data.platform.provider && !s.data.disabledTasks.includes(task), settings: s.data };
}

/**
 * The AI panel on a record: what has been suggested for it, and buttons to ask for more.
 * It stays out of the way when AI is off for the workspace.
 */
export function AiAssist({
  targetId,
  orgUnitId,
  asks,
  invalidate = [],
  title,
  extra,
}: {
  targetId: string;
  orgUnitId?: string | null;
  asks: { task: AiTask; label: string; run: () => Promise<unknown> }[];
  invalidate?: readonly (readonly unknown[])[];
  title?: string;
  extra?: ReactNode;
}) {
  const { t } = useTranslation();
  const s = useAiSettings();
  const on = !!s.data?.enabled && !!s.data.platform.provider;
  const list = useSuggestions({ targetId }, on);
  const ask = useApiMutation({ fn: (a: (typeof asks)[number]) => a.run(), invalidate: [aik.suggestions, ...invalidate] as never, success: t('ai.ready') });
  if (s.isPending || !on) return null;
  const available = asks.filter((a) => !s.data!.disabledTasks.includes(a.task));
  const pending = (list.data ?? []).filter((x) => x.status === 'pending');
  const recent = (list.data ?? []).filter((x) => x.status !== 'pending').slice(0, 3);
  return (
    <section className="ai-assist" aria-label={title ?? t('ai.panel')}>
      <div className="ai-assist__head">
        <h3 className="sub-head">{title ?? t('ai.panel')}</h3>
        <div className="form-actions" style={{ margin: 0 }}>
          {extra}
          {available.map((a) => (
            <Button key={a.task} size="small" busy={ask.isPending && ask.variables?.task === a.task} onClick={() => ask.mutate(a)}>
              {a.label}
            </Button>
          ))}
        </div>
      </div>
      {ask.formError && (
        <p className="form-error" role="alert">
          {ask.formError}
        </p>
      )}
      {list.isPending ? (
        <Loading lines={1} />
      ) : pending.length === 0 && recent.length === 0 ? (
        <p className="small muted">{t('ai.nothingYet')}</p>
      ) : (
        <div className="stack">
          {pending.map((x) => (
            <SuggestionCard key={x.id} s={x} orgUnitId={orgUnitId} invalidate={invalidate} />
          ))}
          {recent.length > 0 && (
            <details className="ai-history">
              <summary>{t('ai.decided', { count: recent.length })}</summary>
              <div className="stack">
                {recent.map((x) => (
                  <SuggestionCard key={x.id} s={x} orgUnitId={orgUnitId} />
                ))}
              </div>
            </details>
          )}
        </div>
      )}
      <p className="small muted">{t('ai.assistNote')}</p>
    </section>
  );
}
