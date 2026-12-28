import { useTranslation } from 'react-i18next';
import { useHistory } from '../../api/admin-queries';
import type { HistoryEntry } from '../../api/models';
import { usePeopleNames } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { Empty, ErrorState, Loading } from '../../ui/States';

const HIDDEN = new Set(['id', 'tenantId', 'version', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy']);
const show = (v: string | null) => (v === null || v === '' ? '—' : v.length > 120 ? `${v.slice(0, 117)}…` : v);

/**
 * Record history viewer (UAD-03): who changed what and when, from the tamper-evident audit trail.
 * Any screen can show it for its record; values are rendered as text only. A screen that already has the
 * entries (a risk's aggregate carries its last 20) passes them in, so people without audit access still see them.
 */
export function RecordHistory({ objectType, id, entries }: { objectType: string; id: string; entries?: HistoryEntry[] }) {
  const { t } = useTranslation();
  const f = useFormat();
  const h = useHistory(objectType, id, !entries);
  const rows = entries ?? h.data ?? [];
  const name = usePeopleNames(rows.map((e) => e.actorId));
  if (!entries && h.isPending) return <Loading />;
  if (!entries && h.isError) return <ErrorState error={h.error} onRetry={() => void h.refetch()} />;
  if (!rows.length) return <Empty title={t('history.none')} body={t('history.noneBody')} />;
  return (
    <ol className="history">
      {[...rows].reverse().map((e) => {
        const items = e.items.filter((i) => !HIDDEN.has(i.fieldName));
        return (
          <li key={e.id} className="history__entry">
            <div className="history__head">
              <b>{t(`history.action.${e.action}`, { defaultValue: e.action })}</b>
              <span className="muted">
                {e.actorId ? name(e.actorId) : t('history.system')} · <span className="num">{`${f.date(e.occurredAt)} ${f.time(e.occurredAt)}`}</span>
              </span>
            </div>
            {items.length > 0 && (
              <table className="t">
                <caption className="visually-hidden">{t('history.changes')}</caption>
                <thead>
                  <tr>
                    <th scope="col" style={{ width: '24%' }}>
                      {t('history.field')}
                    </th>
                    <th scope="col">{t('history.before')}</th>
                    <th scope="col">{t('history.after')}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => (
                    <tr key={i.fieldName}>
                      <td>{i.fieldName}</td>
                      <td className="muted">{show(i.oldValue)}</td>
                      <td>{show(i.newValue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <span className="field__hint">
              {t('history.seq', { seq: e.seq })}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
