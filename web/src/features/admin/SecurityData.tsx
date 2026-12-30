import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, data, query } from '../../api/client';
import { keys, useExports, useSecurityEvents, useTransportHistory } from '../../api/admin-queries';
import type { ChainCheck, TenantExport } from '../../api/models';
import { usePeopleNames } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { CheckboxField, SelectField, TextField } from '../../ui/Field';
import { Facts, PageHeader, Section } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState } from '../../ui/States';
import { pretty } from '../work/WorkPage';
import { RecordHistory } from './RecordHistory';

const HISTORY_TYPES = ['RISK', 'CONTROL', 'ISSUE', 'INCIDENT', 'ACTION_PLAN', 'INDICATOR', 'USER', 'ROLE', 'ORG_UNIT', 'SCORING_PROFILE', 'POLICY', 'VENDOR'];

function ChainChecks() {
  const { t } = useTranslation();
  const verify = useApiMutation({ fn: async () => data<ChainCheck>(await api.POST('/v1/audit/verify')) });
  const anchors = useApiMutation({ fn: async () => data<{ ok: boolean; checked: number; results: unknown[] }>(await api.POST('/v1/audit/anchors/verify')) });
  return (
    <Section title={t('admin.chain')}>
      <p className="muted" style={{ marginBottom: 16, maxWidth: '70ch' }}>
        {t('admin.chainIntro')}
      </p>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        <Button variant="primary" onClick={() => verify.mutate(undefined)} busy={verify.isPending}>
          {t('admin.chainVerify')}
        </Button>
        <Button onClick={() => anchors.mutate(undefined)} busy={anchors.isPending}>
          {t('admin.anchorsVerify')}
        </Button>
      </div>
      <div role="status" style={{ display: 'grid', gap: 12 }}>
        {verify.data && (
          <div className="panel">
            <Facts
              items={[
                [t('admin.chainResult'), verify.data.ok ? <SeverityChip key="r" status band="LOW" label={t('admin.chainIntact')} /> : <SeverityChip key="r" status band="CRITICAL" label={t('admin.chainBroken', { seq: verify.data.firstBadSeq ?? '?' })} />],
                [t('admin.chainChecked'), <span key="c" className="num">{verify.data.checked}</span>],
                [t('admin.chainHead'), <span key="h" className="num" style={{ fontSize: 12 }}>{`#${verify.data.headSeq} ${verify.data.headHash.slice(0, 16)}…`}</span>],
              ]}
            />
          </div>
        )}
        {anchors.data && (
          <p className="panel">
            {anchors.data.checked === 0 ? t('admin.anchorsNone') : anchors.data.ok ? t('admin.anchorsOk', { count: anchors.data.checked }) : t('admin.anchorsBad', { count: anchors.data.checked })}
          </p>
        )}
        {(verify.formError || anchors.formError) && <p className="form-error">{verify.formError ?? anchors.formError}</p>}
      </div>
    </Section>
  );
}

function Events() {
  const { t } = useTranslation();
  const f = useFormat();
  const list = useSecurityEvents();
  const name = usePeopleNames((list.data?.items ?? []).map((e) => e.actorId));
  const [type, setType] = useState('');
  const rows = (list.data?.items ?? []).filter((e) => !type || e.eventType === type);
  const types = [...new Set((list.data?.items ?? []).map((e) => e.eventType))].sort();
  return (
    <Section title={t('admin.securityEvents')}>
      <div style={{ maxWidth: 320, marginBottom: 12 }}>
        <SelectField filter label={t('admin.eventType')} placeholder={t('admin.allEvents')} options={types.map((x) => ({ value: x, label: x }))} value={type} onChange={(e) => setType(e.target.value)} />
      </div>
      {list.isError ? (
        <ErrorState error={list.error} />
      ) : (
        <DataTable
          caption={t('admin.securityEvents')}
          loading={list.isPending}
          rows={rows}
          rowKey={(e) => e.id}
          empty={<Empty title={t('admin.eventsNone')} />}
          columns={[
            { key: 'when', header: t('notif.when'), sortValue: (e) => e.occurredAt, render: (e) => <span className="num">{`${f.shortDate(e.occurredAt)} ${f.time(e.occurredAt)}`}</span> },
            { key: 'type', header: t('admin.eventType'), sortValue: (e) => e.eventType, render: (e) => <span className="num">{e.eventType}</span> },
            { key: 'who', header: t('admin.actor'), render: (e) => (e.actorId ? name(e.actorId) : '—') },
            { key: 'ip', header: t('admin.ip'), render: (e) => <span className="num">{e.ip ?? '—'}</span> },
          ]}
          initialSort={{ key: 'when', dir: 'desc' }}
        />
      )}
    </Section>
  );
}

function HistoryLookup() {
  const { t } = useTranslation();
  const [type, setType] = useState('RISK');
  const [id, setId] = useState('');
  const [shown, setShown] = useState<{ type: string; id: string } | null>(null);
  const valid = /^[0-9a-f-]{36}$/i.test(id.trim());
  return (
    <Section title={t('history.lookup')}>
      <p className="muted" style={{ marginBottom: 12, maxWidth: '70ch' }}>
        {t('history.lookupIntro')}
      </p>
      <form
        className="form-row"
        style={{ alignItems: 'end', marginBottom: 16 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) setShown({ type, id: id.trim() });
        }}
      >
        <SelectField label={t('admin.objectType')} options={HISTORY_TYPES.map((o) => ({ value: o, label: t(`objects.${o}`, { defaultValue: pretty(o) }) }))} value={type} onChange={(e) => setType(e.target.value)} />
        <TextField label={t('history.recordId')} hint={t('history.recordIdHint')} value={id} onChange={(e) => setId(e.target.value)} error={id && !valid ? t('history.badId') : undefined} />
        <div>
          <Button type="submit" disabled={!valid}>
            {t('history.show')}
          </Button>
        </div>
      </form>
      {shown && <RecordHistory objectType={shown.type} id={shown.id} />}
    </Section>
  );
}

/** Security events, audit-chain verification and the record history viewer (UAD-03, UAD-09). */
export function SecurityPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  return (
    <>
      <PageHeader title={t('admin.s.security')} intro={t('admin.securityIntro')} />
      {p.can('AUDIT_LOG', 'VERIFY') && <ChainChecks />}
      {p.can('SECURITY_EVENT', 'DISPLAY') && <Events />}
      {p.can('AUDIT_LOG', 'DISPLAY') && <HistoryLookup />}
    </>
  );
}

const PARTS = ['customFields', 'numberRanges', 'riskCategories', 'driverCategories', 'impactCategories', 'riskTemplates', 'regulatorRules', 'scoringProfile'] as const;
const size = (b: TenantExport['sizeBytes']) => (b == null ? '—' : `${(Number(b) / 1024 / 1024).toFixed(1)} MB`);

function Exports() {
  const { t } = useTranslation();
  const f = useFormat();
  const list = useExports();
  const start = useApiMutation({ fn: async () => data(await api.POST('/v1/tenant/exports')), invalidate: [keys.exports], success: t('admin.exportStarted') });
  const download = useApiMutation({
    fn: async (id: string) => {
      const r = await api.GET('/v1/tenant/exports/{id}/download', { params: { path: { id } }, parseAs: 'blob' });
      const blob = data<Blob>(r);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `tenant-export-${id}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    },
  });
  return (
    <Section title={t('admin.exports')} actions={<Button onClick={() => start.mutate(undefined)} busy={start.isPending}>{t('admin.exportStart')}</Button>}>
      <p className="muted" style={{ marginBottom: 12, maxWidth: '70ch' }}>
        {t('admin.exportsIntro')}
      </p>
      {(start.formError || download.formError) && <p className="form-error" role="alert" style={{ marginBottom: 12 }}>{start.formError ?? download.formError}</p>}
      <DataTable
        caption={t('admin.exports')}
        loading={list.isPending}
        rows={list.data ?? []}
        rowKey={(e) => e.id}
        empty={<Empty title={t('admin.exportsNone')} />}
        columns={[
          { key: 'when', header: t('notif.when'), render: (e) => `${f.shortDate(e.createdAt)} ${f.time(e.createdAt)}` },
          { key: 'status', header: t('work.state'), render: (e) => (e.status === 'ready' ? <SeverityChip status band="LOW" label={t('admin.ready')} /> : e.status === 'failed' ? <SeverityChip status band="CRITICAL" label={t('admin.failed')} /> : t('admin.building')) },
          { key: 'size', header: t('admin.size'), align: 'end', render: (e) => size(e.sizeBytes) },
          {
            key: 'act',
            header: t('home.action'),
            hideHeader: true,
            align: 'end',
            render: (e) =>
              e.status === 'ready' ? (
                <Button size="small" variant="quiet" onClick={() => download.mutate(e.id)} busy={download.isPending && download.variables === e.id}>
                  {t('admin.download')}
                </Button>
              ) : null,
          },
        ]}
      />
    </Section>
  );
}

function Transport() {
  const { t } = useTranslation();
  const f = useFormat();
  const history = useTransportHistory();
  const [parts, setParts] = useState<string[]>([...PARTS]);
  const [bundle, setBundle] = useState<unknown>(null);
  const [fileError, setFileError] = useState<string>();
  const exp = useApiMutation({
    fn: async () => data<unknown>(await api.POST('/v1/config/transport/exports', { body: { parts: parts as never } })),
    invalidate: [keys.transport],
    success: t('admin.transportExported'),
    onDone: (b) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' }));
      a.download = `config-bundle-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
    },
  });
  const imp = useApiMutation({
    fn: async (dryRun: boolean) =>
      data<{ dryRun: boolean; alreadyImportedAt: string | null; summary: Record<string, number>; changes: { part: string; key: string; action: string; reason?: string }[] }>(
        await api.POST('/v1/config/transport/imports', { body: { bundle, dryRun } as never }),
      ),
    invalidate: [keys.transport],
    success: (r) => (r.dryRun ? '' : t('admin.transportImported')),
  });
  const running = imp.isPending ? imp.variables : undefined;
  return (
    <Section title={t('admin.transport')}>
      <p className="muted" style={{ marginBottom: 16, maxWidth: '70ch' }}>
        {t('admin.transportIntro')}
      </p>
      <div className="panel" style={{ display: 'grid', gap: 12, marginBottom: 16 }}>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="field__label">{t('admin.transportParts')}</legend>
          <div className="checks">
            {PARTS.map((p) => (
              <CheckboxField key={p} label={t(`admin.part.${p}`)} checked={parts.includes(p)} onChange={(e) => setParts((x) => (e.target.checked ? [...x, p] : x.filter((y) => y !== p)))} />
            ))}
          </div>
        </fieldset>
        <div>
          <Button onClick={() => exp.mutate(undefined)} busy={exp.isPending} disabled={!parts.length}>
            {t('admin.transportExport')}
          </Button>
        </div>
      </div>
      <div className="panel" style={{ display: 'grid', gap: 12, marginBottom: 16 }}>
        <div className="field">
          <label className="field__label" htmlFor="bundle-file">
            {t('admin.transportFile')}
          </label>
          <span className="field__hint">{t('admin.transportFileHint')}</span>
          <input
            id="bundle-file"
            type="file"
            accept="application/json,.json"
            onChange={async (e) => {
              setFileError(undefined);
              imp.reset();
              const file = e.target.files?.[0];
              if (!file) return setBundle(null);
              try {
                setBundle(JSON.parse(await file.text()));
              } catch {
                setBundle(null);
                setFileError(t('admin.transportBadFile'));
              }
            }}
          />
          {fileError && <span className="field__error">{fileError}</span>}
        </div>
        <div style={{ display: 'flex', gap: 12 }}>
          <Button onClick={() => imp.mutate(true)} disabled={!bundle} busy={running === true}>
            {t('admin.transportCheck')}
          </Button>
          {imp.data?.dryRun && !imp.data.alreadyImportedAt && (
            <Button variant="primary" onClick={() => imp.mutate(false)} busy={running === false}>
              {t('admin.transportApply', { count: (imp.data.summary.create ?? 0) + (imp.data.summary.update ?? 0) })}
            </Button>
          )}
        </div>
        <div role="status">
          {imp.formError && <p className="form-error">{imp.formError}</p>}
          {imp.data?.alreadyImportedAt && <p>{t('admin.transportAlready', { date: f.date(imp.data.alreadyImportedAt) })}</p>}
          {imp.data && (
            <p>
              {t('admin.transportSummary', { create: imp.data.summary.create ?? 0, update: imp.data.summary.update ?? 0, unchanged: imp.data.summary.unchanged ?? 0, skipped: imp.data.summary.skipped ?? 0 })}
            </p>
          )}
        </div>
        {imp.data && imp.data.changes.some((c) => c.action !== 'unchanged') && (
          <DataTable
            caption={t('admin.transportChanges')}
            rows={imp.data.changes.filter((c) => c.action !== 'unchanged')}
            rowKey={(c) => `${c.part}:${c.key}`}
            columns={[
              { key: 'part', header: t('admin.transportPart'), render: (c) => t(`admin.part.${c.part}`, { defaultValue: c.part }) },
              { key: 'key', header: t('admin.transportKey'), render: (c) => <span className="num">{c.key}</span> },
              { key: 'action', header: t('admin.action'), render: (c) => t(`admin.change.${c.action}`, { defaultValue: c.action }) + (c.reason ? ` (${c.reason})` : '') },
            ]}
          />
        )}
      </div>
      <DataTable
        caption={t('admin.transportHistory')}
        loading={history.isPending}
        rows={history.data ?? []}
        rowKey={(h) => h.id}
        empty={<Empty title={t('admin.transportNone')} />}
        columns={[
          { key: 'when', header: t('notif.when'), render: (h) => `${f.shortDate(h.createdAt)} ${f.time(h.createdAt)}` },
          { key: 'dir', header: t('admin.direction'), render: (h) => t(`admin.dir.${h.direction}`) },
          { key: 'parts', header: t('admin.transportParts'), render: (h) => h.parts.map((p) => t(`admin.part.${p}`, { defaultValue: p })).join(', ') },
        ]}
      />
    </Section>
  );
}

function Retention() {
  const { t } = useTranslation();
  const f = useFormat();
  const due = useQuery({
    queryKey: ['documents', 'retention-due'],
    queryFn: async () => data<{ id: string; title: string; objectType: string; objectId: string; retentionUntil: string }[]>(await api.GET('/v1/documents/retention-due', { params: query({}) })),
  });
  return (
    <Section title={t('admin.retention')}>
      <p className="muted" style={{ marginBottom: 12, maxWidth: '70ch' }}>
        {t('admin.retentionIntro')}
      </p>
      <DataTable
        caption={t('admin.retention')}
        loading={due.isPending}
        rows={due.data ?? []}
        rowKey={(d) => d.id}
        empty={<Empty title={t('admin.retentionNone')} body={t('admin.retentionNoneBody')} />}
        columns={[
          { key: 'title', header: t('work.title'), render: (d) => d.title },
          { key: 'obj', header: t('admin.objectType'), render: (d) => t(`objects.${d.objectType}`, { defaultValue: pretty(d.objectType) }) },
          { key: 'until', header: t('admin.retainUntil'), render: (d) => f.date(d.retentionUntil) },
        ]}
      />
    </Section>
  );
}

/** Retention, tenant export and configuration transport (UAD-10). */
export function DataPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  return (
    <>
      <PageHeader title={t('admin.s.data')} intro={t('admin.dataIntro')} />
      {p.can('TENANT', 'EXPORT') && <Exports />}
      {p.can('CONFIG', 'TRANSPORT') && <Transport />}
      {p.can('EVIDENCE', 'LEGAL_HOLD') && <Retention />}
    </>
  );
}
