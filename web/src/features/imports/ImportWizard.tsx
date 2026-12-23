import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { ek, parseCsv, useImportFields, useImportReport, useImports } from '../../api/event-queries';
import type { ImportReport } from '../../api/models';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState } from '../../ui/States';

type Target = 'risk' | 'control';
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Guesses which column holds which field from how registers usually name them. The person confirms every choice. */
function guess(headers: string[], fields: string[]) {
  const alias: Record<string, string[]> = {
    title: ['title', 'risk', 'riskname', 'risktitle', 'control', 'controlname', 'name'],
    description: ['description', 'details', 'desc'],
    orgUnitCode: ['orgunit', 'orgunitcode', 'unit', 'department', 'businessunit', 'function'],
    categoryCode: ['category', 'categorycode', 'riskcategory'],
    ownerEmail: ['owner', 'owneremail', 'email', 'riskowner', 'controlowner'],
    type: ['type', 'controltype'],
    nature: ['nature', 'automation', 'manualautomated'],
    frequency: ['frequency', 'howoften'],
    keyControl: ['key', 'keycontrol'],
    legacyId: ['id', 'legacyid', 'ref', 'reference', 'riskid', 'controlid'],
  };
  const out: Record<string, string> = {};
  const used = new Set<string>();
  for (const f of fields) {
    const h = headers.find((x) => !used.has(x) && (alias[f] ?? [f.toLowerCase()]).includes(norm(x)));
    if (h) {
      out[h] = f;
      used.add(h);
    }
  }
  return out;
}

/**
 * The spreadsheet import (UMG-01): choose what to import, upload a CSV, match its columns, check the dry run,
 * then load. Nothing is created until the last step, and the reconciliation shows that every row is accounted for.
 */
export function ImportWizard() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const fields = useImportFields();
  const history = useImports();
  const input = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState<Target>('risk');
  const [file, setFile] = useState<{ name: string; headers: string[]; rows: Record<string, string>[] } | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [jobId, setJobId] = useState<string | null>(null);
  const [dupes, setDupes] = useState(false);
  const [readError, setReadError] = useState('');
  const report = useImportReport(jobId);
  const recon = useQuery({
    queryKey: ['imports', jobId, 'reconciliation'],
    enabled: !!jobId && report.data?.job.status === 'loaded',
    queryFn: async () => data<{ balanced: boolean; sourceRows: number; loadedRows: number; skippedRows: number; errorRows: number; duplicateRows: number; presentInRegister: number }>(await api.GET('/v1/imports/{id}/reconciliation', { params: { path: { id: jobId! } } })),
  });
  const spec = fields.data?.[target];
  const allFields = useMemo(() => [...(spec?.required ?? []), ...(spec?.optional ?? [])], [spec]);
  const mapped = new Set(Object.values(mapping));
  const missing = (spec?.required ?? []).filter((r) => !mapped.has(r));
  const step = !file ? 1 : !jobId ? 2 : report.data?.job.status === 'loaded' ? 4 : 3;

  const dryRun = useApiMutation({
    fn: async () =>
      data<ImportReport | { job?: { id: string }; id?: string; importId?: string }>(
        await api.POST('/v1/imports/json', { body: { target, fileName: file!.name, rows: file!.rows, mapping: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)) } }),
      ),
    invalidate: [ek.imports],
    success: '',
    onDone: (r) => {
      const id = 'job' in r && r.job ? r.job.id : ((r as { id?: string; importId?: string }).id ?? (r as { importId?: string }).importId);
      if (id) setJobId(id);
    },
  });
  const load = useApiMutation({
    fn: async () => data(await api.POST('/v1/imports/{id}/load', { params: { path: { id: jobId! } }, body: { includeDuplicates: dupes } })),
    invalidate: [ek.importJob(jobId ?? ''), ek.imports, ['risks'], ['controls']],
    success: t('imp.loaded'),
  });

  const read = async (f: File | undefined) => {
    if (!f) return;
    setReadError('');
    if (!/\.(csv|txt)$/i.test(f.name)) {
      setReadError(t('imp.csvOnly'));
      return;
    }
    if (f.size > 10 * 1024 * 1024) {
      setReadError(t('imp.tooBig'));
      return;
    }
    const parsed = parseCsv(await f.text());
    if (!parsed.headers.length || !parsed.rows.length) {
      setReadError(t('imp.empty'));
      return;
    }
    if (parsed.rows.length > 20_000) {
      setReadError(t('imp.tooMany'));
      return;
    }
    setFile({ name: f.name, ...parsed });
    setMapping(guess(parsed.headers, allFields));
    setJobId(null);
  };
  const reset = () => {
    setFile(null);
    setJobId(null);
    setMapping({});
    if (input.current) input.current.value = '';
  };
  const job = report.data?.job;

  if (!perms.can('IMPORT', 'RUN')) return <Empty title={t('imp.noAccess')} />;
  return (
    <>
      <PageHeader title={t('imp.title')} intro={t('imp.intro')} />
      <ol className="steps" aria-label={t('imp.progress')}>
        {[1, 2, 3, 4].map((n) => (
          <li key={n} className={n === step ? 'is-now' : n < step ? 'is-done' : undefined} aria-current={n === step ? 'step' : undefined}>
            <span className="num">{n}</span> {t(`imp.step.${n}`)}
          </li>
        ))}
      </ol>

      {step === 1 && (
        <Section title={t('imp.step.1')}>
          <SelectField label={t('imp.what')} required options={[{ value: 'risk', label: t('imp.risks') }, { value: 'control', label: t('imp.controls') }]} value={target} onChange={(e) => setTarget(e.target.value as Target)} />
          {spec && (
            <p className="field__hint">
              {t('imp.needs', { required: spec.required.map((x) => t(`imp.f.${x}`, { defaultValue: x })).join(', '), optional: spec.optional.map((x) => t(`imp.f.${x}`, { defaultValue: x })).join(', ') })}
            </p>
          )}
          <input ref={input} type="file" accept=".csv,text/csv" hidden data-testid="import-file" onChange={(e) => void read(e.target.files?.[0])} />
          <div>
            <Button variant="primary" onClick={() => input.current?.click()}>
              {t('imp.chooseFile')}
            </Button>
          </div>
          {readError && (
            <p className="field__error" role="alert">
              {readError}
            </p>
          )}
          <p className="field__hint">{t('imp.csvHint')}</p>
        </Section>
      )}

      {step === 2 && file && (
        <Section title={t('imp.step.2')} actions={<Button size="small" variant="quiet" onClick={reset}>{t('imp.otherFile')}</Button>}>
          <p>{t('imp.fileSummary', { name: file.name, rows: t('imp.nRows', { count: file.rows.length }), cols: t('imp.nColumns', { count: file.headers.length }) })}</p>
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('imp.mapping')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('imp.column')}</th>
                  <th scope="col">{t('imp.example')}</th>
                  <th scope="col" style={{ width: 260 }}>{t('imp.becomes')}</th>
                </tr>
              </thead>
              <tbody>
                {file.headers.map((h) => (
                  <tr key={h}>
                    <th scope="row" style={{ textAlign: 'left', fontWeight: 600 }}>{h}</th>
                    <td className="muted">{file.rows.find((r) => r[h])?.[h]?.slice(0, 60) ?? ''}</td>
                    <td>
                      <select className="cell-input" aria-label={t('imp.mapColumn', { column: h })} value={mapping[h] ?? ''} onChange={(e) => setMapping({ ...mapping, [h]: e.target.value })}>
                        <option value="">{t('imp.skip')}</option>
                        {allFields.map((x) => (
                          <option key={x} value={x} disabled={mapped.has(x) && mapping[h] !== x}>
                            {t(`imp.f.${x}`, { defaultValue: x })}
                            {spec?.required.includes(x) ? ` (${t('imp.required')})` : ''}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {missing.length > 0 && <Banner tone="critical">{t('imp.missing', { list: missing.map((x) => t(`imp.f.${x}`, { defaultValue: x })).join(', ') })}</Banner>}
          {dryRun.formError && <Banner tone="critical">{dryRun.formError}</Banner>}
          <div className="form-actions">
            <Button variant="primary" disabled={missing.length > 0} busy={dryRun.isPending} onClick={() => dryRun.mutate(undefined)}>
              {t('imp.check')}
            </Button>
          </div>
          <p className="field__hint">{t('imp.checkHint')}</p>
        </Section>
      )}

      {step >= 3 && job && (
        <Section title={step === 3 ? t('imp.step.3') : t('imp.step.4')}>
          <div className="stats">
            <div className="stat">
              <span className="stat__label">{t('imp.rows')}</span>
              <b className="stat__value num">{job.sourceRows}</b>
            </div>
            <div className="stat">
              <span className="stat__label">{t('imp.ready')}</span>
              <b className="stat__value num">{job.validRows}</b>
            </div>
            <div className={`stat${job.errorRows ? ' stat--bad' : ''}`}>
              <span className="stat__label">{t('imp.errors')}</span>
              <b className="stat__value num">{job.errorRows}</b>
            </div>
            <div className="stat">
              <span className="stat__label">{t('imp.duplicates')}</span>
              <b className="stat__value num">{job.duplicateRows}</b>
            </div>
            {step === 4 && (
              <div className="stat">
                <span className="stat__label">{t('imp.loadedN')}</span>
                <b className="stat__value num">{job.loadedRows}</b>
              </div>
            )}
          </div>
          {report.data!.problems.length > 0 && (
            <div className="table-wrap">
              <table className="t">
                <caption>{t('imp.problems')}</caption>
                <thead>
                  <tr>
                    <th scope="col" style={{ width: 80 }}>{t('imp.row')}</th>
                    <th scope="col">{t('imp.problem')}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.data!.problems.slice(0, 200).map((p) => (
                    <tr key={p.rowNo}>
                      <td className="num">{p.rowNo}</td>
                      <td>{p.status === 'duplicate' ? t('imp.dupeOf', { of: p.duplicateOf ?? '' }) : (p.errors ?? []).join('; ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {step === 3 && (
            <>
              {job.duplicateRows > 0 && <CheckboxField label={t('imp.includeDupes')} checked={dupes} onChange={(e) => setDupes(e.target.checked)} />}
              {load.formError && <Banner tone="critical">{load.formError}</Banner>}
              <div className="form-actions">
                <Button variant="primary" disabled={job.validRows + (dupes ? job.duplicateRows : 0) === 0} busy={load.isPending} onClick={() => load.mutate(undefined)}>
                  {t('imp.load', { count: job.validRows + (dupes ? job.duplicateRows : 0) })}
                </Button>
                <Button variant="quiet" onClick={() => setJobId(null)}>
                  {t('imp.backToMapping')}
                </Button>
              </div>
              <p className="field__hint">{t('imp.loadHint')}</p>
            </>
          )}
          {step === 4 && recon.data && (
            <Banner tone={recon.data.balanced ? undefined : 'critical'}>
              {recon.data.balanced ? t('imp.balanced', { rows: recon.data.sourceRows, loaded: recon.data.loadedRows, present: recon.data.presentInRegister }) : t('imp.unbalanced')}
            </Banner>
          )}
          {step === 4 && (
            <div className="form-actions" style={{ marginTop: 12 }}>
              <Link to={target === 'risk' ? '/risks?status=draft' : '/controls'} className="btn btn--primary">
                {target === 'risk' ? t('imp.seeRisks') : t('imp.seeControls')}
              </Link>
              <Button variant="quiet" onClick={reset}>
                {t('imp.another')}
              </Button>
            </div>
          )}
        </Section>
      )}
      {report.isError && <ErrorState error={report.error} />}

      <Section title={t('imp.history')}>
        {(history.data ?? []).length === 0 ? (
          <p className="muted">{t('imp.noHistory')}</p>
        ) : (
          <ul className="plain rows">
            {history.data!.slice(0, 10).map((h) => (
              <li key={h.id}>
                <span>
                  <b>{h.fileName}</b>
                  <span className="t__sub">
                    {t(`imp.${h.target}s`)} · {f.dateTime(h.createdAt)}
                  </span>
                </span>
                <span className="muted">{t('imp.historyRow', { loaded: h.loadedRows, rows: h.sourceRows, errors: t('imp.nErrors', { count: h.errorRows }) })}</span>
                <span>{t(`imp.status.${h.status}`, { defaultValue: h.status })}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
