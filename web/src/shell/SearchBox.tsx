import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, query } from '../api/client';
import { usePermissions } from '../perm/permissions';
import { Icon } from './icons';

interface Hit {
  kind: 'risk' | 'control';
  id: string;
  no: string;
  title: string;
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Global search (UFN-03) as an ARIA combobox. The API has no cross-object search yet, so this asks
 * the risk and control lists (each limited to what the user may see) and groups the answers.
 */
export function SearchBox() {
  const { t } = useTranslation();
  const perms = usePermissions();
  const navigate = useNavigate();
  const id = useId();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const q = useDebounced(text.trim(), 250);
  const canRisks = perms.can('RISK', 'DISPLAY');
  const canControls = perms.can('CONTROL', 'DISPLAY');

  const results = useQuery({
    queryKey: ['search', q, canRisks, canControls],
    enabled: q.length >= 2 && (canRisks || canControls),
    queryFn: async ({ signal }) => {
      const [risks, controls] = await Promise.all([
        canRisks ? api.GET('/v1/risks', { params: query({ q, limit: 6, status: 'active' }), signal }).then((r) => data<{ items: { id: string; riskNo: string; title: string }[] }>(r).items) : [],
        canControls ? api.GET('/v1/controls', { params: query({ q }), signal }).then((r) => data<{ id: string; controlNo: string; title: string }[]>(r).slice(0, 6)) : [],
      ]);
      return [
        ...risks.map((r): Hit => ({ kind: 'risk', id: r.id, no: r.riskNo, title: r.title })),
        ...controls.map((c): Hit => ({ kind: 'control', id: c.id, no: c.controlNo, title: c.title })),
      ];
    },
  });

  const hits = q.length >= 2 ? (results.data ?? []) : [];
  const show = open && q.length >= 2;
  const go = (h: Hit) => {
    setOpen(false);
    setText('');
    navigate(h.kind === 'risk' ? `/risks/${h.id}` : `/controls/${h.id}`);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, hits.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter' && show && hits[active]) {
      e.preventDefault();
      go(hits[active]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  if (!canRisks && !canControls) return <div style={{ flex: '0 1 420px' }} />;

  const groups: [Hit['kind'], string][] = [
    ['risk', t('search.risks')],
    ['control', t('search.controls')],
  ];

  return (
    <div className="search" role="search">
      <label htmlFor={`${id}-input`} className="visually-hidden">
        {t('search.label')}
      </label>
      <span className="search__icon">
        <Icon name="search" />
      </span>
      <input
        ref={input}
        id={`${id}-input`}
        className="search__input"
        type="search"
        autoComplete="off"
        role="combobox"
        aria-expanded={show}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={show && hits[active] ? `${id}-opt-${active}` : undefined}
        placeholder={t('search.placeholder')}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={onKey}
      />
      {show && (
        <ul className="search__pop" id={`${id}-list`} role="listbox" aria-label={t('search.label')}>
          {results.isFetching && hits.length === 0 && <li className="search__msg">{t('search.searching')}</li>}
          {!results.isFetching && hits.length === 0 && <li className="search__msg">{t('search.none', { q })}</li>}
          {groups.map(([kind, label]) =>
            hits.some((h) => h.kind === kind) ? (
              <li key={kind} role="presentation">
                <div className="search__group" aria-hidden="true">
                  {label}
                </div>
                <ul role="group" aria-label={label} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {hits.map((h, i) =>
                    h.kind === kind ? (
                      <li
                        key={h.id}
                        id={`${id}-opt-${i}`}
                        role="option"
                        aria-selected={i === active}
                        className="search__opt"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => go(h)}
                        onMouseEnter={() => setActive(i)}
                      >
                        {h.title}
                        <small>{h.no}</small>
                      </li>
                    ) : null,
                  )}
                </ul>
              </li>
            ) : null,
          )}
        </ul>
      )}
      <span className="visually-hidden" role="status" aria-live="polite">
        {show && !results.isFetching ? t('search.count', { count: hits.length }) : ''}
      </span>
    </div>
  );
}
