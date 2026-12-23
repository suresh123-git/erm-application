import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Value used for sorting; columns without it are not sortable. */
  sortValue?: (row: T) => string | number | null | undefined;
  align?: 'start' | 'end';
  width?: string;
  /** Keep the header for screen readers but don't show it (e.g. an actions column). */
  hideHeader?: boolean;
}

export interface DataTableProps<T> {
  caption: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Shown instead of the table when there are no rows. */
  empty?: ReactNode;
  loading?: boolean;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
}

/** The one table every list uses: real <table> semantics, sortable headers announced with aria-sort. */
export function DataTable<T>({ caption, columns, rows, rowKey, empty, loading, initialSort }: DataTableProps<T>) {
  const { t } = useTranslation();
  const [sort, setSort] = useState(initialSort);

  const sorted = useMemo(() => {
    const col = sort && columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return rows;
    const v = col.sortValue;
    const dir = sort!.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = v(a);
      const y = v(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1; // blanks last either way
      if (y == null) return -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * dir;
    });
  }, [rows, columns, sort]);

  if (!loading && rows.length === 0 && empty) return <>{empty}</>;

  return (
    <div className="table-wrap">
      <table className="t" aria-busy={loading || undefined}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => {
              const active = sort?.key === c.key;
              const ariaSort = active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined;
              return (
                <th key={c.key} scope="col" aria-sort={ariaSort} style={{ width: c.width, textAlign: c.align === 'end' ? 'right' : undefined }}>
                  {c.sortValue ? (
                    <button type="button" onClick={() => setSort({ key: c.key, dir: active && sort!.dir === 'asc' ? 'desc' : 'asc' })}>
                      {c.header}
                      <span aria-hidden="true">{active ? (sort!.dir === 'asc' ? '▲' : '▼') : ''}</span>
                      {!active && <span className="visually-hidden">{t('table.sortable')}</span>}
                    </button>
                  ) : c.hideHeader ? (
                    <span className="visually-hidden">{c.header}</span>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {loading
            ? [0, 1, 2, 3].map((i) => (
                <tr key={i}>
                  {columns.map((c) => (
                    <td key={c.key}>
                      <span className="skeleton" style={{ height: 14, width: '70%' }} />
                    </td>
                  ))}
                </tr>
              ))
            : sorted.map((row) => (
                <tr key={rowKey(row)}>
                  {columns.map((c) => (
                    <td key={c.key} className={c.align === 'end' ? 't__num' : undefined}>
                      {c.render(row)}
                    </td>
                  ))}
                </tr>
              ))}
        </tbody>
      </table>
    </div>
  );
}
