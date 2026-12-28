import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiProblem } from '../../api/problem';
import { ck, downloadDocument, previewUrl, uploadEvidence, useDocument, useDocuments } from '../../api/control-queries';
import type { EvidenceDocument } from '../../api/models';
import { usePeopleNames } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { Button } from '../../ui/Button';
import { TextField } from '../../ui/Field';
import { Dialog } from '../../ui/Dialog';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { useToast } from '../../ui/Misc';
import { DocumentAi, MarkedText, useDocumentRanges } from '../ai/Assist';

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.txt,.log,.csv,.docx,.xlsx,.pptx,.eml';
const size = (b: number) => (b < 1024 ? `${b} B` : b < 1024 ** 2 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 ** 2).toFixed(1)} MB`);

export function ScanStatus({ status }: { status: string }) {
  const { t } = useTranslation();
  return <span className={`scan scan--${status}`}>{t(`evidence.scan.${status}`, { defaultValue: status })}</span>;
}

/**
 * Shows one document inline. PDFs and images render as they are, Office files arrive converted to PDF,
 * text is shown as text. The file is fetched with the user's token and shown from a local object URL in
 * a sandboxed frame, so nothing in it can run.
 */
export function DocumentViewer({ id, version, onClose, canUpload = false }: { id: string; version?: number; onClose: () => void; canUpload?: boolean }) {
  const { t } = useTranslation();
  const f = useFormat();
  const doc = useDocument(id);
  const ranges = useDocumentRanges(id, version ?? doc.data?.currentVersion);
  const [view, setView] = useState<{ url: string; mime: string; text: string | null } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const v = version ?? doc.data?.currentVersion;
  const ver = doc.data?.versions?.find((x) => x.version === v);

  useEffect(() => {
    let url: string | null = null;
    let live = true;
    setView(null);
    setError(null);
    previewUrl(id, version)
      .then((p) => {
        url = p.url;
        if (live) setView(p);
        else URL.revokeObjectURL(p.url);
      })
      .catch((e) => live && setError(e));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, version]);

  return (
    <Dialog
      open
      title={doc.data?.title ?? t('evidence.document')}
      description={ver ? `${ver.filename} · ${size(ver.sizeBytes)} · ${t('evidence.versionN', { n: ver.version })} · ${f.date(ver.uploadedAt)}` : undefined}
      onClose={onClose}
      footer={
        <>
          <Button onClick={() => void downloadDocument(id, v)}>{t('evidence.download')}</Button>
          <Button variant="primary" onClick={onClose}>
            {t('action.close')}
          </Button>
        </>
      }
    >
      <div className="viewer">
        {error ? (
          <ErrorState error={error} />
        ) : !view ? (
          <Loading lines={4} />
        ) : view.text !== null ? (
          <MarkedText text={view.text} ranges={ranges} />
        ) : view.mime.startsWith('image/') ? (
          <img src={view.url} alt={doc.data?.title ?? ''} className="viewer__img" />
        ) : (
          <iframe title={t('evidence.previewOf', { title: doc.data?.title ?? '' })} src={view.url} sandbox="" className="viewer__frame" />
        )}
      </div>
      {ver && (
        <p className="field__hint num" style={{ wordBreak: 'break-all' }}>
          SHA-256 {ver.sha256} · <ScanStatus status={ver.scanStatus} />
        </p>
      )}
      <DocumentAi documentId={id} version={v} canUpload={canUpload} />
    </Dialog>
  );
}

/** Upload one file, as new evidence or as a new version. Shows progress and the scanner's verdict. */
export function UploadButton({
  target,
  label,
  onDone,
  askTitle = true,
}: {
  target: { objectType: string; objectId: string } | { documentId: string };
  label: string;
  onDone?: (d: EvidenceDocument) => void;
  askTitle?: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const send = async (f: File, docTitle: string) => {
    setBusy(true);
    setError('');
    try {
      const d = await uploadEvidence(f, 'documentId' in target ? target : { ...target, title: docTitle });
      await qc.invalidateQueries({ queryKey: ['documents'] });
      toast(t('evidence.uploaded', { name: f.name }));
      setFile(null);
      onDone?.(d);
    } catch (e) {
      setError(e instanceof ApiProblem ? (e.code === 'malware_detected' ? t('evidence.blocked') : e.detail) : t('evidence.uploadFailed'));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const pick = (f: File | undefined) => {
    if (!f) return;
    if ('documentId' in target || !askTitle) void send(f, f.name.replace(/\.[^.]+$/, ''));
    else {
      setFile(f);
      setTitle(f.name.replace(/\.[^.]+$/, ''));
    }
  };

  return (
    <>
      <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => pick(e.target.files?.[0])} data-testid="evidence-file" />
      <Button size="small" busy={busy && !file} onClick={() => input.current?.click()}>
        {label}
      </Button>
      {error && !file && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      <Dialog
        open={!!file}
        title={t('evidence.addTitle')}
        description={file ? `${file.name} · ${size(file.size)}` : undefined}
        onClose={() => setFile(null)}
        footer={
          <>
            <Button onClick={() => setFile(null)}>{t('action.cancel')}</Button>
            <Button variant="primary" busy={busy} onClick={() => file && title.trim() && void send(file, title.trim())}>
              {t('evidence.upload')}
            </Button>
          </>
        }
      >
        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
        <TextField label={t('evidence.docTitle')} required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} hint={t('evidence.scanHint')} />
      </Dialog>
    </>
  );
}

/** Evidence on a record: list, upload (scanned for malware first), view, download and add versions (UCM-03). */
export function EvidencePanel({ objectType, objectId, canUpload }: { objectType: string; objectId: string; canUpload: boolean }) {
  const { t } = useTranslation();
  const f = useFormat();
  const docs = useDocuments(objectType, objectId);
  const names = usePeopleNames(docs.data?.map((d) => d.createdBy) ?? []);
  const [viewing, setViewing] = useState<string | null>(null);

  return (
    <div className="stack" style={{ gap: 12 }}>
      {canUpload && (
        <div>
          <UploadButton target={{ objectType, objectId }} label={t('evidence.add')} />
          <p className="field__hint">{t('evidence.types')}</p>
        </div>
      )}
      {docs.isPending ? (
        <Loading lines={2} />
      ) : docs.isError ? (
        <ErrorState error={docs.error} onRetry={() => void docs.refetch()} />
      ) : docs.data.length === 0 ? (
        <Empty title={t('evidence.none')} body={canUpload ? t('evidence.noneBody') : undefined} />
      ) : (
        <ul className="plain rows">
          {docs.data.map((d) => (
            <li key={d.id}>
              <span>
                <button type="button" className="linkish" onClick={() => setViewing(d.id)}>
                  {d.title}
                </button>
                <span className="t__sub">
                  {t('evidence.versionN', { n: d.currentVersion })} · {names(d.createdBy)} · {f.date(d.createdAt)}
                  {d.legalHold && ` · ${t('evidence.onHold')}`}
                </span>
              </span>
              <span style={{ display: 'flex', gap: 8 }}>
                <Button size="small" variant="quiet" onClick={() => void downloadDocument(d.id)} aria-label={t('evidence.downloadOf', { title: d.title })}>
                  {t('evidence.download')}
                </Button>
                {canUpload && <UploadButton target={{ documentId: d.id }} label={t('evidence.newVersion')} />}
              </span>
            </li>
          ))}
        </ul>
      )}
      {viewing && <DocumentViewer id={viewing} canUpload={canUpload} onClose={() => setViewing(null)} />}
    </div>
  );
}


