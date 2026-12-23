import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, data, query } from '../api/client';

export interface Person {
  id: string;
  name: string;
  email: string;
  status: string;
}

/** Names for a set of user ids, from the people directory (any signed-in user may read it). */
export function usePeopleNames(ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter((x): x is string => !!x))].sort();
  const q = useQuery({
    queryKey: ['people', 'ids', unique.join(',')],
    enabled: unique.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const out: Person[] = [];
      for (let i = 0; i < unique.length; i += 100) out.push(...data<Person[]>(await api.GET('/v1/people', { params: query({ ids: unique.slice(i, i + 100).join(',') }) })));
      return out;
    },
  });
  const map = new Map((q.data ?? []).map((p) => [p.id, p]));
  return (id: string | null | undefined) => (id ? (map.get(id)?.name ?? '…') : '—');
}

/**
 * Choose a colleague by typing part of their name or email (ARIA combobox). Shows at most 20 matches,
 * like the directory does, so it never lists the whole organisation.
 */
export function PersonPicker({
  label,
  value,
  onChange,
  error,
  hint,
  required,
  exclude = [],
}: {
  label: string;
  value: Person | null;
  onChange: (p: Person | null) => void;
  error?: string;
  hint?: string;
  required?: boolean;
  exclude?: string[];
}) {
  const { t } = useTranslation();
  const id = useId();
  const [text, setText] = useState(value?.name ?? '');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  useEffect(() => {
    const h = setTimeout(() => setDebounced(text.trim()), 200);
    return () => clearTimeout(h);
  }, [text]);
  useEffect(() => setText(value?.name ?? ''), [value?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const res = useQuery({
    queryKey: ['people', 'q', debounced],
    enabled: open && debounced.length >= 2 && debounced !== value?.name,
    queryFn: async () => data<Person[]>(await api.GET('/v1/people', { params: query({ q: debounced }) })),
  });
  const options = (res.data ?? []).filter((p) => !exclude.includes(p.id));
  const show = open && debounced.length >= 2 && debounced !== value?.name;
  const pick = (p: Person) => {
    onChange(p);
    setText(p.name);
    setOpen(false);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, options.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter' && show && options[active]) {
      e.preventDefault();
      pick(options[active]);
    } else if (e.key === 'Escape') setOpen(false);
  };
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ') || undefined;

  return (
    <div className="field" style={{ position: 'relative' }}>
      <label className="field__label" htmlFor={id}>
        {label}
        {!required && <span className="field__req"> {t('field.optional')}</span>}
      </label>
      {hint && (
        <span className="field__hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      <input
        id={id}
        className="input"
        role="combobox"
        aria-expanded={show}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={show && options[active] ? `${id}-o${active}` : undefined}
        aria-invalid={error ? true : undefined}
        aria-required={required || undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        placeholder={t('people.placeholder')}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(0);
          if (value) onChange(null);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={onKey}
      />
      {show && (
        <ul id={`${id}-list`} role="listbox" aria-label={label} className="search__pop" style={{ top: '100%' }}>
          {res.isFetching && !options.length && <li className="search__msg">{t('search.searching')}</li>}
          {!res.isFetching && !options.length && <li className="search__msg">{t('people.none', { q: debounced })}</li>}
          {options.map((p, i) => (
            <li
              key={p.id}
              id={`${id}-o${i}`}
              role="option"
              aria-selected={i === active}
              className="search__opt"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(p)}
              onMouseEnter={() => setActive(i)}
            >
              {p.name}
              <small>{p.email}</small>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <span className="field__error" id={`${id}-err`}>
          {error}
        </span>
      )}
    </div>
  );
}
