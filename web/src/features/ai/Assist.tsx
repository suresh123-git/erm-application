import { Fragment, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { aik, useDocumentFacts, useSuggestions } from '../../api/ai-queries';
import { api, data } from '../../api/client';
import type { Suggestion } from '../../api/models';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { SelectField, TextField } from '../../ui/Field';
import { FormDialog, PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { AiAssist, SuggestionCard, useAiAvailable } from './Suggestions';

export interface Range {
  start: number;
  end: number;
  quote: string;
  label: string;
}

/**
 * Splits text into plain and marked pieces for the ranges whose text really is the quote, so a
 * highlight never points at the wrong words (offsets from another version, say). Overlaps are dropped.
 */
export function highlight(text: string, ranges: Range[]): { text: string; mark?: string }[] {
  const ok = ranges
    .filter((r) => r.start >= 0 && r.end <= text.length && r.start < r.end && text.slice(r.start, r.end) === r.quote)
    .sort((a, b) => a.start - b.start)
    .filter((r, i, all) => i === 0 || r.start >= all[i - 1]!.end);
  const out: { text: string; mark?: string }[] = [];
  let at = 0;
  for (const r of ok) {
    if (r.start > at) out.push({ text: text.slice(at, r.start) });
    out.push({ text: text.slice(r.start, r.end), mark: r.label });
    at = r.end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

export function MarkedText({ text, ranges }: { text: string; ranges: Range[] }) {
  return (
    <pre className="viewer__text">
      {highlight(text, ranges).map((p, i) =>
        p.mark ? (
          <mark key={i} title={p.mark}>
            {p.text}
          </mark>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </pre>
  );
}

/** Field names the API accepts: lower case, starting with a letter, up to 40 characters. */
export const fieldName = (label: string) =>
  label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/, '')
    .slice(0, 40);

const PRESETS = [
  { label: 'Period', description: 'the period the evidence covers' },
  { label: 'Reviewer', description: 'who reviewed or approved it' },
  { label: 'Completed on', description: 'the date it was completed or signed' },
];

function ExtractDialog({ documentId, version, onClose }: { documentId: string; version?: number; onClose: () => void }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState(PRESETS);
  const [shown, setShown] = useState(false);
  const names = rows.map((r) => fieldName(r.label));
  const errs = rows.map((r, i) => ({
    label: names[i]!.length < 2 ? t('ai.err.label') : names.indexOf(names[i]!) !== i ? t('ai.err.sameLabel') : undefined,
    description: r.description.trim().length < 3 ? t('ai.err.description') : undefined,
  }));
  const bad = !rows.length || errs.some((e) => e.label || e.description);
  const m = useApiMutation({
    fn: async () =>
      data<Suggestion>(
        await api.POST('/v1/ai/suggest/evidence-extraction', {
          body: { documentId, ...(version ? { version } : {}), fields: rows.map((r, i) => ({ name: names[i], description: r.description.trim() })) } as never,
        }),
      ),
    invalidate: [aik.suggestions],
    success: t('ai.ready'),
    onDone: onClose,
  });
  const put = (i: number, patch: Partial<(typeof rows)[number]>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <FormDialog
      open
      title={t('ai.extractTitle')}
      description={t('ai.extractIntro')}
      submitLabel={t('ai.extractRun')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!bad) m.mutate(undefined);
      }}
    >
      {rows.map((r, i) => (
        <div key={i} className="form-row">
          <TextField label={t('ai.fieldLabel')} required value={r.label} onChange={(e) => put(i, { label: e.target.value })} error={shown ? errs[i]!.label : undefined} />
          <TextField label={t('ai.fieldWhat')} required value={r.description} onChange={(e) => put(i, { description: e.target.value })} error={shown ? errs[i]!.description : undefined} />
          <Button size="small" variant="quiet" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={t('ai.removeField', { label: r.label || i + 1 })}>
            {t('ai.remove')}
          </Button>
        </div>
      ))}
      <div>
        <Button size="small" disabled={rows.length >= 20} onClick={() => setRows([...rows, { label: '', description: '' }])}>
          {t('ai.addField')}
        </Button>
      </div>
    </FormDialog>
  );
}

/** Facts found in a document, accepted or waiting, as ranges to mark in its text. */
export function useDocumentRanges(documentId: string, version?: number) {
  const { on } = useAiAvailable('evidence_extraction');
  const facts = useDocumentFacts(on ? documentId : '');
  const sugg = useSuggestions({ targetId: documentId, status: 'pending' }, on);
  const ranges: Range[] = [
    ...(facts.data ?? []).filter((x) => !version || x.version === version).map((x) => ({ start: x.charStart, end: x.charEnd, quote: x.quote, label: `${x.name.replace(/_/g, ' ')}: ${x.value}` })),
    ...(sugg.data ?? [])
      .filter((s) => s.kind === 'evidence_extraction' && (!version || s.payload.version === version))
      .flatMap((s) => (s.payload.fields as { name: string; value: string; quote: string; start: number; end: number }[]).map((x) => ({ ...x, label: `${x.name.replace(/_/g, ' ')}: ${x.value}` }))),
  ];
  return ranges;
}

/** The AI part of a document's viewer: facts found by AI, waiting for a person or accepted. */
export function DocumentAi({ documentId, version, canUpload }: { documentId: string; version?: number; canUpload: boolean }) {
  const { t } = useTranslation();
  const f = useFormat();
  const { on } = useAiAvailable('evidence_extraction');
  const facts = useDocumentFacts(on ? documentId : '');
  const [asking, setAsking] = useState(false);
  if (!on) return null;
  return (
    <>
      <AiAssist
        targetId={documentId}
        title={t('ai.docPanel')}
        asks={[]}
        invalidate={[aik.facts(documentId)]}
        extra={
          canUpload && (
            <Button size="small" onClick={() => setAsking(true)}>
              {t('ai.extractRun')}
            </Button>
          )
        }
      />
      {facts.data && facts.data.length > 0 && (
        <section aria-label={t('ai.factsTitle')}>
          <h3 className="sub-head">{t('ai.factsTitle')}</h3>
          <ul className="plain rows">
            {facts.data.map((x) => (
              <li key={x.id}>
                <span>
                  <b>{x.name.replace(/_/g, ' ')}</b> {x.value}
                  <span className="t__sub">{t('ai.factMeta', { version: x.version, when: f.date(x.acceptedAt) })}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {asking && <ExtractDialog documentId={documentId} version={version} onClose={() => setAsking(false)} />}
    </>
  );
}

const targetLink = (s: Suggestion): string | null => {
  if (!s.targetId) return s.kind === 'narrative' ? '/reports/narratives' : null;
  switch (s.targetType) {
    case 'RISK':
      return `/risks/${s.targetId}`;
    case 'CONTROL':
      return `/controls/${s.targetId}`;
    case 'REG_CHANGE':
      return `/regulatory/${s.targetId}`;
    case 'SIGNAL':
      return '/risks/signals';
    case 'REPORT':
      return '/reports/narratives';
    default:
      return null;
  }
};

/** My work: AI suggestions waiting for a person, each with a link to where it applies. */
export function MySuggestions() {
  const { t } = useTranslation();
  const { on, ready } = useAiAvailable('risk_category');
  const list = useSuggestions({ status: 'pending' }, on);
  if (!ready) return <Loading />;
  if (!on) return <Empty title={t('ai.offTitle')} body={t('ai.offBody')} />;
  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  if (!list.data.length) return <Empty title={t('ai.noPending')} body={t('ai.noPendingBody')} />;
  return (
    <div className="stack">
      <p className="small muted">{t('ai.pendingIntro')}</p>
      {list.data.map((s) => {
        const to = targetLink(s);
        return (
          <div key={s.id} className="stack" style={{ gap: 4 }}>
            {to && (
              <Link to={to} className="small">
                {t(`ai.openTarget.${s.targetType}`)}
              </Link>
            )}
            <SuggestionCard s={s} />
          </div>
        );
      })}
    </div>
  );
}

const KINDS = ['risk_profile_summary', 'issue_status_summary', 'engagement_summary'] as const;

/** AIA-04: draft summaries from computed facts, edited and accepted by a person. */
export function NarrativesPage() {
  const { t } = useTranslation();
  const { on, ready } = useAiAvailable('narrative');
  const p = usePermissions();
  const list = useSuggestions({ kind: 'narrative' }, on);
  const [kind, setKind] = useState<(typeof KINDS)[number]>('risk_profile_summary');
  const [audience, setAudience] = useState('the board risk committee');
  const ask = useApiMutation({
    fn: async () => data<Suggestion>(await api.POST('/v1/ai/suggest/narrative', { body: { kind, audience: audience.trim() } as never })),
    invalidate: [aik.suggestions],
    success: t('ai.ready'),
  });
  let body: ReactNode;
  if (!ready) body = <Loading />;
  else if (!on) body = <Empty title={t('ai.offTitle')} body={t('ai.offBody')} />;
  else
    body = (
      <>
        {p.can('REPORT', 'DISPLAY') && (
          <div className="panel stack">
            <div className="form-row">
              <SelectField
                label={t('ai.narrativeKind')}
                value={kind}
                onChange={(e) => setKind(e.target.value as (typeof KINDS)[number])}
                options={KINDS.map((k) => ({ value: k, label: t(`ai.narrative.${k}`) }))}
              />
              <TextField label={t('ai.audience')} value={audience} onChange={(e) => setAudience(e.target.value)} hint={t('ai.audienceHint')} />
            </div>
            {ask.formError && (
              <p className="form-error" role="alert">
                {ask.formError}
              </p>
            )}
            <div className="form-actions">
              <Button variant="primary" busy={ask.isPending} disabled={audience.trim().length < 3} onClick={() => ask.mutate(undefined)}>
                {t('ai.draftIt')}
              </Button>
            </div>
          </div>
        )}
        <Section title={t('ai.drafts')}>
          {list.isPending ? (
            <Loading />
          ) : list.isError ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : !list.data.length ? (
            <p className="muted">{t('ai.noDrafts')}</p>
          ) : (
            <div className="stack">
              {list.data.map((s) => (
                <SuggestionCard key={s.id} s={s} />
              ))}
            </div>
          )}
        </Section>
      </>
    );
  return (
    <>
      <PageHeader title={t('ai.narrativesTitle')} intro={t('ai.narrativesIntro')} />
      {body}
    </>
  );
}
