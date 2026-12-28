import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { fk, usePromotion, usePromotions, useTenantKeys } from '../../api/f10-queries';
import type { Promotion, PromotionChange, PromotionStatus, TenantKey } from '../../api/models';
import { useMe } from '../../api/queries';
import { usePeopleNames } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';

const PARTS = ['customFields', 'numberRanges', 'riskCategories', 'driverCategories', 'impactCategories', 'riskTemplates', 'regulatorRules', 'scoringProfile'] as const;
const KEY_ARN = /^arn:aws:kms:[a-z0-9-]+:\d{12}:key\/[0-9a-f-]{36}$/;

function keyTone(s: TenantKey['status']) {
  return s === 'active' ? 'low' : s === 'unavailable' ? 'critical' : s === 'verified' ? 'medium' : 'neutral';
}

/** UEN-01: the tenant's own encryption key: register, verify, activate by a second administrator, rotate, release. */
export function KeysPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const me = useMe();
  const q = useTenantKeys();
  const names = usePeopleNames((q.data?.keys ?? []).flatMap((k) => [k.registeredBy, k.activatedBy ?? '']).filter(Boolean));
  const [dialog, setDialog] = useState<'' | 'register' | { release: TenantKey }>('');
  const [copied, setCopied] = useState(false);
  const canChange = p.can('TENANT_KEY', 'CHANGE');
  const act = useApiMutation({
    fn: async ({ id, step }: { id: string; step: 'verify' | 'activate' }) =>
      data<TenantKey>(
        step === 'verify' ? await api.POST('/v1/encryption/keys/{id}/verify', { params: { path: { id } } }) : await api.POST('/v1/encryption/keys/{id}/activate', { params: { path: { id } } }),
      ),
    invalidate: [fk.keys],
    success: (k) => (k.status === 'active' ? t('ent.activated') : k.status === 'verified' ? t('ent.verified') : t('ent.checkFailed')),
  });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const x = q.data;
  const active = x.keys.find((k) => k.status === 'active');
  const rekeying = active && !active.rekeyDoneAt;
  const policy = JSON.stringify({ Version: '2012-10-17', Statement: x.policy.statements }, null, 2);
  return (
    <>
      <PageHeader
        title={t('ent.keysTitle')}
        intro={t('ent.keysIntro')}
        actions={
          canChange && (
            <Button variant="primary" onClick={() => setDialog('register')}>
              {t('ent.register')}
            </Button>
          )
        }
      />
      {act.formError && <Banner tone="critical">{act.formError}</Banner>}
      {x.keys.some((k) => k.status === 'unavailable') && <Banner tone="critical">{t('ent.unavailableBanner')}</Banner>}
      <div className="stats">
        <Stat value={x.current ? t('ent.customerKey') : t('ent.platformKey')} label={t('ent.encryptingWith')} />
        <Stat
          value={active ? active.rekeyed : 0}
          label={t('ent.rekeyed')}
          note={active ? (rekeying ? t('ent.rekeying') : active.rekeyDoneAt ? t('ent.rekeyDone', { date: f.date(active.rekeyDoneAt) }) : undefined) : t('ent.noRekey')}
        />
        <Stat value={(active ?? x.keys[0])?.lastCheckAt ? f.shortDate((active ?? x.keys[0])!.lastCheckAt!) : '—'} label={t('ent.lastCheck')} />
      </div>
      {x.current && (
        <p className="small">
          {t('ent.current')} <code className="num">{x.current}</code>
        </p>
      )}
      <Section title={t('ent.keys')}>
        {x.keys.length === 0 ? (
          <Empty title={t('ent.noKeys')} body={t('ent.noKeysBody')} />
        ) : (
          <ul className="plain rows">
            {x.keys.map((k) => {
              const mineRegistered = k.registeredBy === me.data?.user.id;
              return (
                <li key={k.id}>
                  <span style={{ minWidth: 0 }}>
                    <code className="num" style={{ wordBreak: 'break-all' }}>
                      {k.keyArn}
                    </code>
                    <span className="t__sub">
                      <span className={`chip chip--${keyTone(k.status)}`}>
                        <span className="chip__dot" aria-hidden="true" />
                        {t(`ent.keyStatus.${k.status}`)}
                      </span>{' '}
                      {t('ent.registeredBy', { who: names(k.registeredBy), when: f.date(k.createdAt) })}
                      {k.activatedBy && k.activatedAt && ` · ${t('ent.activatedBy', { who: names(k.activatedBy), when: f.date(k.activatedAt) })}`}
                      {k.retiredAt && ` · ${t('ent.retiredOn', { when: f.date(k.retiredAt) })}`}
                    </span>
                    {k.lastError && <span className="t__sub">{t('ent.lastError', { error: k.lastError })}</span>}
                    {k.status === 'verified' && mineRegistered && <span className="t__sub">{t('ent.secondAdmin')}</span>}
                  </span>
                  {canChange && (
                    <span className="row-actions">
                      {k.status === 'registered' && (
                        <Button size="small" busy={act.isPending} onClick={() => act.mutate({ id: k.id, step: 'verify' })}>
                          {t('ent.verify')}
                        </Button>
                      )}
                      {k.status === 'unavailable' && (
                        <Button size="small" busy={act.isPending} onClick={() => act.mutate({ id: k.id, step: 'verify' })}>
                          {t('ent.checkAgain')}
                        </Button>
                      )}
                      {k.status === 'verified' && !mineRegistered && (
                        <Button size="small" variant="primary" busy={act.isPending} onClick={() => act.mutate({ id: k.id, step: 'activate' })}>
                          {t('ent.activate')}
                        </Button>
                      )}
                      {k.status === 'retired' && (
                        <Button size="small" variant="quiet" onClick={() => setDialog({ release: k })}>
                          {t('ent.release')}
                        </Button>
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      <Section
        title={t('ent.policyTitle')}
        actions={
          <Button
            size="small"
            onClick={() => {
              void navigator.clipboard?.writeText(policy).then(() => setCopied(true));
            }}
          >
            {copied ? t('ent.copied') : t('ent.copyPolicy')}
          </Button>
        }
      >
        <p className="small">{t('ent.policyIntro')}</p>
        <ul className="small">
          {x.policy.requirements.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <pre className="ai-pre" tabIndex={0} aria-label={t('ent.policyTitle')}>
          {policy}
        </pre>
      </Section>
      {dialog === 'register' && <RegisterDialog onClose={() => setDialog('')} />}
      {typeof dialog === 'object' && <ReleaseDialog k={dialog.release} onClose={() => setDialog('')} />}
    </>
  );
}

function RegisterDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [arn, setArn] = useState('');
  const [shown, setShown] = useState(false);
  const err = KEY_ARN.test(arn.trim()) ? undefined : t('ent.err.arn');
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/encryption/keys', { body: { keyArn: arn.trim() } as never })),
    invalidate: [fk.keys],
    success: t('ent.registered'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('ent.register')}
      description={t('ent.registerIntro')}
      submitLabel={t('ent.register')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <TextField label={t('ent.arn')} required hint={t('ent.arnHint')} spellCheck={false} value={arn} onChange={(e) => setArn(e.target.value)} error={shown ? err : m.fieldErrors.keyArn} />
    </FormDialog>
  );
}

function ReleaseDialog({ k, onClose }: { k: TenantKey; onClose: () => void }) {
  const { t } = useTranslation();
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/encryption/keys/{id}/release', { params: { path: { id: k.id } } })),
    invalidate: [fk.keys],
    success: t('ent.released'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      danger
      title={t('ent.release')}
      description={t('ent.releaseIntro')}
      submitLabel={t('ent.release')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => m.mutate(undefined)}
    >
      <p>
        <code className="num" style={{ wordBreak: 'break-all' }}>
          {k.keyArn}
        </code>
      </p>
    </FormDialog>
  );
}

function statusTone(s: PromotionStatus) {
  return s === 'applied' ? 'low' : s === 'pending' ? 'medium' : s === 'rejected' ? 'high' : 'neutral';
}

function PromotionList({ rows, sandbox }: { rows: Promotion[]; sandbox: boolean }) {
  const { t } = useTranslation();
  const f = useFormat();
  return (
    <div className="table-wrap">
      <table className="t">
        <caption className="visually-hidden">{t('ent.promotions')}</caption>
        <thead>
          <tr>
            <th scope="col" style={{ width: '48%' }}>
              {t('ent.request')}
            </th>
            <th scope="col">{sandbox ? t('ent.parts') : t('ent.fromSandbox')}</th>
            <th scope="col">{t('ent.changes')}</th>
            <th scope="col">{t('ent.status')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <Link to={`/admin/promotions/${r.id}`} style={{ fontWeight: 600 }}>
                  {r.note}
                </Link>
                <span className="t__sub">
                  <span className="num">{r.promotionNo}</span> · {r.requestedByName} · {f.shortDate(r.createdAt)}
                </span>
              </td>
              <td>{sandbox ? r.parts.map((p) => t(`admin.part.${p}`, { defaultValue: p })).join(', ') : <span className="num">{r.sourceCode}</span>}</td>
              <td>{t('ent.summaryShort', { create: r.preview.summary.create ?? 0, update: r.preview.summary.update ?? 0 })}</td>
              <td>
                <span className={`chip chip--${statusTone(r.status)}`}>
                  <span className="chip__dot" aria-hidden="true" />
                  {t(`ent.promoStatus.${r.status}`)}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * UEN-02: in a sandbox, what it has asked production to take and the outcome; in production, the
 * requests waiting for an administrator who did not make them.
 */
export function PromotionsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const sandbox = me.data?.tenant.kind === 'sandbox';
  const [status, setStatus] = useState<PromotionStatus | ''>('pending');
  const q = usePromotions(sandbox ? undefined : status || undefined);
  const [open, setOpen] = useState(false);
  if (me.isPending) return <Loading />;
  const waiting = sandbox && (q.data ?? []).some((r) => r.status === 'pending');
  return (
    <>
      <PageHeader
        title={t('ent.promotionsTitle')}
        intro={sandbox ? t('ent.promotionsSandboxIntro') : t('ent.promotionsProdIntro')}
        actions={
          sandbox && (
            <Button variant="primary" disabled={waiting} onClick={() => setOpen(true)}>
              {t('ent.requestPromotion')}
            </Button>
          )
        }
      />
      {sandbox && <Banner>{waiting ? t('ent.oneAtATime') : t('ent.sandboxBanner', { code: me.data?.tenant.code ?? '' })}</Banner>}
      {!sandbox && (
        <div className="panel filters">
          <div className="filters__row">
            <div className="pills" role="group" aria-label={t('ent.status')}>
              {(['pending', 'applied', 'rejected', 'withdrawn', 'expired', ''] as const).map((s) => (
                <button key={s || 'all'} type="button" className="pill" aria-pressed={status === s} onClick={() => setStatus(s)}>
                  {s ? t(`ent.promoStatus.${s}`) : t('ent.all')}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      <div className="panel">
        {q.isPending ? (
          <Loading />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : q.data.length === 0 ? (
          <Empty title={sandbox ? t('ent.noRequests') : status === 'pending' ? t('ent.noPending') : t('ent.noPromotions')} body={sandbox ? t('ent.noRequestsBody') : t('ent.noPendingBody')} />
        ) : (
          <PromotionList rows={q.data} sandbox={sandbox} />
        )}
      </div>
      {open && <RequestDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function RequestDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [parts, setParts] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [shown, setShown] = useState(false);
  const err = note.trim().length < 10 ? t('ent.err.note') : undefined;
  const m = useApiMutation({
    fn: async () => data<Promotion>(await api.POST('/v1/config/promotions', { body: { note: note.trim(), ...(parts.length ? { parts } : {}) } as never })),
    invalidate: [fk.promotions],
    success: (r) => t('ent.requestSent', { no: r.promotionNo }),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('ent.requestPromotion')}
      description={t('ent.requestIntro')}
      submitLabel={t('ent.sendRequest')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <fieldset className="checks">
        <legend className="field__label">{t('ent.parts')}</legend>
        <p className="field__hint">{t('ent.partsHint')}</p>
        {PARTS.map((p) => (
          <CheckboxField
            key={p}
            label={t(`admin.part.${p}`, { defaultValue: p })}
            checked={parts.includes(p)}
            onChange={(e) => setParts(e.target.checked ? [...parts, p] : parts.filter((x) => x !== p))}
          />
        ))}
      </fieldset>
      <TextAreaField label={t('ent.note')} required rows={3} hint={t('ent.noteHint')} value={note} onChange={(e) => setNote(e.target.value)} error={shown ? err : undefined} />
    </FormDialog>
  );
}

function ChangeTable({ changes, caption }: { changes: PromotionChange[]; caption: string }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const rows = changes.filter((c) => all || c.action !== 'unchanged');
  return (
    <>
      <CheckboxField label={t('ent.showUnchanged', { count: changes.filter((c) => c.action === 'unchanged').length })} checked={all} onChange={(e) => setAll(e.target.checked)} />
      {rows.length === 0 ? (
        <p className="muted">{t('ent.nothingChanges')}</p>
      ) : (
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{caption}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.transportPart')}</th>
                <th scope="col">{t('admin.transportKey')}</th>
                <th scope="col">{t('ent.whatHappens')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={`${c.part}:${c.key}`}>
                  <td>{t(`admin.part.${c.part}`, { defaultValue: c.part })}</td>
                  <td className="num">{c.key}</td>
                  <td>{t(`ent.action.${c.action}`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function PromotionPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const q = usePromotion(id);
  const names = usePeopleNames(q.data?.decidedBy ? [q.data.decidedBy] : []);
  const sandbox = me.data?.tenant.kind === 'sandbox';
  const [dialog, setDialog] = useState<'' | 'apply' | 'reject'>('');
  const withdraw = useApiMutation({
    fn: async () => data(await api.POST('/v1/config/promotions/{id}/withdraw', { params: { path: { id } } })),
    invalidate: [fk.promotion(id), fk.promotions],
    success: t('ent.withdrawn'),
  });
  if (q.isPending || me.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const x = q.data;
  const ownRequest = x.requestedBySubject === me.data?.user.idpSubject;
  const pending = x.status === 'pending';
  const preview = x.current ?? x.preview;
  return (
    <>
      <PageHeader
        back={<Link to="/admin/promotions">{t('ent.promotionsTitle')}</Link>}
        title={x.note}
        intro={
          <>
            <span className="num">{x.promotionNo}</span> · {t(`ent.promoStatus.${x.status}`)} · {t('ent.fromCode', { code: x.sourceCode })}
          </>
        }
        actions={
          pending &&
          (sandbox ? (
            <Button busy={withdraw.isPending} onClick={() => withdraw.mutate(undefined)}>
              {t('ent.withdraw')}
            </Button>
          ) : (
            !ownRequest && (
              <>
                <Button variant="primary" onClick={() => setDialog('apply')}>
                  {t('ent.apply')}
                </Button>
                <Button onClick={() => setDialog('reject')}>{t('ent.reject')}</Button>
              </>
            )
          ))
        }
      />
      {withdraw.formError && <Banner tone="critical">{withdraw.formError}</Banner>}
      {pending && !sandbox && ownRequest && <Banner>{t('ent.ownRequest')}</Banner>}
      {pending && x.changedSinceRequest && <Banner tone="critical">{t('ent.changedSince')}</Banner>}
      <Facts
        items={[
          [t('ent.requestedBy'), t('ent.requestedText', { who: x.requestedByName, when: f.dateTime(x.createdAt) })],
          [t('ent.parts'), x.parts.map((p) => t(`admin.part.${p}`, { defaultValue: p })).join(', ')],
          [
            t('ent.summary'),
            t('admin.transportSummary', { create: preview.summary.create ?? 0, update: preview.summary.update ?? 0, unchanged: preview.summary.unchanged ?? 0, skipped: preview.summary.skipped ?? 0 }),
          ],
          pending
            ? [t('ent.expires'), f.dateTime(x.expiresAt)]
            : [t('ent.decided'), x.decidedAt ? t('ent.decidedText', { who: x.decidedBy ? names(x.decidedBy) : '—', when: f.dateTime(x.decidedAt) }) : '—'],
          [
            t('ent.bundle'),
            <code key="h" className="num">
              {x.bundleHash.slice(0, 16)}
            </code>,
          ],
        ]}
      />
      {x.decisionComment && (
        <Section title={t('ent.decisionComment')}>
          <p className="prose">{x.decisionComment}</p>
        </Section>
      )}
      <Section title={pending && x.current ? t('ent.previewNow') : t('ent.preview')}>
        <ChangeTable changes={preview.changes} caption={t('ent.preview')} />
      </Section>
      {dialog === 'apply' && <ApplyDialog x={x} onClose={() => setDialog('')} />}
      {dialog === 'reject' && <RejectDialog x={x} onClose={() => setDialog('')} />}
    </>
  );
}

function ApplyDialog({ x, onClose }: { x: Promotion; onClose: () => void }) {
  const { t } = useTranslation();
  const [ack, setAck] = useState(false);
  const [comment, setComment] = useState('');
  const [shown, setShown] = useState(false);
  const preview = x.current ?? x.preview;
  const err = x.changedSinceRequest && !ack ? t('ent.err.ack') : undefined;
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/config/promotions/{id}/decision', {
          params: { path: { id: x.id } },
          body: { decision: 'apply', acknowledgeChanges: ack, ...(comment.trim() ? { comment: comment.trim() } : {}) } as never,
        }),
      ),
    invalidate: [fk.promotion(x.id), fk.promotions],
    success: t('ent.applied'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('ent.applyTitle', { no: x.promotionNo })}
      description={t('ent.applyIntro', { create: preview.summary.create ?? 0, update: preview.summary.update ?? 0 })}
      submitLabel={t('ent.apply')}
      busy={m.isPending}
      error={m.formError ?? (shown ? err : undefined)}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      {x.changedSinceRequest && <CheckboxField label={t('ent.ack')} checked={ack} onChange={(e) => setAck(e.target.checked)} />}
      <TextAreaField label={t('ent.comment')} rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
    </FormDialog>
  );
}

function RejectDialog({ x, onClose }: { x: Promotion; onClose: () => void }) {
  const { t } = useTranslation();
  const [comment, setComment] = useState('');
  const [shown, setShown] = useState(false);
  const err = comment.trim().length < 5 ? t('ent.err.reason') : undefined;
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/config/promotions/{id}/decision', { params: { path: { id: x.id } }, body: { decision: 'reject', comment: comment.trim() } as never })),
    invalidate: [fk.promotion(x.id), fk.promotions],
    success: t('ent.rejected'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      danger
      title={t('ent.rejectTitle', { no: x.promotionNo })}
      submitLabel={t('ent.reject')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <TextAreaField label={t('ent.rejectReason')} required rows={3} hint={t('ent.rejectHint')} value={comment} onChange={(e) => setComment(e.target.value)} error={shown ? err : undefined} />
    </FormDialog>
  );
}
