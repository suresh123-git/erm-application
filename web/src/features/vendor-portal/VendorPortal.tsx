import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { Question, QuestionnaireDefinition } from '../../api/models';
import { ApiProblem, toProblem } from '../../api/problem';
import { useFormat } from '../../lib/format';
import { Mark } from '../../shell/icons';
import { Button } from '../../ui/Button';
import { TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { PageHeader } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';

/**
 * UTP-02: the portal a vendor's staff use to answer our questionnaires. It has its own short
 * session from the API (8 hours, one vendor), never the staff sign-in, and shows no scores,
 * ratings or internal notes: only the questions, their answers and why an assessment came back.
 */
const KEY = 'erm.vendorSession';
const session = {
  get: () => {
    try {
      const s = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as {
        token: string;
        until: number;
      } | null;
      return s && s.until > Date.now() ? s.token : null;
    } catch {
      return null;
    }
  },
  set: (token: string, seconds: number) => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ token, until: Date.now() + seconds * 1000 - 60_000 }));
    } catch {
      /* storage blocked: the session lasts for this page only */
    }
    memory = token;
  },
  clear: () => {
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      /* nothing stored */
    }
    memory = null;
  },
};
let memory: string | null = null;
const token = () => session.get() ?? memory;

async function portal<T>(path: string, init: RequestInit & { ifMatch?: number } = {}): Promise<{ body: T; etag: string | null }> {
  const headers = new Headers(init.headers);
  const tk = token();
  if (tk) headers.set('Authorization', `Bearer ${tk}`);
  if (init.body) headers.set('Content-Type', 'application/json');
  if (init.ifMatch !== undefined) headers.set('If-Match', `"${init.ifMatch}"`);
  const res = await fetch(new URL(`/v1/vendor-portal${path}`, window.location.origin), { ...init, headers, cache: 'no-store' });
  if (!res.ok) {
    const p = await toProblem(res);
    if (res.status === 401 && path !== '/session') session.clear();
    throw p;
  }
  return {
    body: (res.status === 204 ? null : await res.json()) as T,
    etag: res.headers.get('etag'),
  };
}

interface PortalMe {
  name: string;
  email: string;
  vendorName: string;
  vendorNo: string;
  organisation: string;
}
interface PortalAssessmentRow {
  id: string;
  assessmentNo: string;
  status: 'sent' | 'submitted' | 'in_review' | 'completed';
  dueDate: string;
  questionnaire: string;
}
interface PortalAssessment {
  id: string;
  assessmentNo: string;
  status: PortalAssessmentRow['status'];
  dueDate: string;
  version: number;
  questionnaire: QuestionnaireDefinition;
  answers: Record<string, unknown>;
  returnedWithNote: string | null;
}

const usePortalMe = (enabled: boolean) =>
  useQuery({
    queryKey: ['vendor-portal', 'me'],
    enabled,
    retry: false,
    queryFn: async () => (await portal<PortalMe>('/me')).body,
  });

export function VendorPortalRoot() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const invite = params.get('invite');
  const qc = useQueryClient();
  const [, rerender] = useState(0);
  const exchange = useMutation({
    mutationFn: async (code: string) =>
      (
        await portal<{ token: string; expiresIn: number }>('/session', {
          method: 'POST',
          body: JSON.stringify({ invite: code }),
        })
      ).body,
    onSuccess: (s) => {
      session.set(s.token, s.expiresIn);
      qc.clear();
      rerender((x) => x + 1);
    },
  });
  // A link from an email signs in once; the code is removed from the address straight away, and
  // spent only once even when React runs the effect twice.
  const spent = useRef<string | null>(null);
  useEffect(() => {
    if (invite && spent.current !== invite) {
      spent.current = invite;
      const n = new URLSearchParams(params);
      n.delete('invite');
      setParams(n, { replace: true });
      exchange.mutate(invite);
    }
  }, [invite]); // eslint-disable-line react-hooks/exhaustive-deps
  const signedIn = !!token();
  const me = usePortalMe(signedIn);
  const signOut = () => {
    session.clear();
    qc.clear();
    rerender((x) => x + 1);
  };

  return (
    <div className="portal">
      <header className="portal__bar">
        <span className="portal__brand">
          <Mark size={22} /> {me.data ? t('vp.fromOrg', { org: me.data.organisation }) : t('vp.title')}
        </span>
        {signedIn && me.data && (
          <span className="portal__who">
            <span>
              {me.data.name} · {me.data.vendorName}
            </span>
            <Button size="small" variant="quiet" onClick={signOut}>
              {t('vp.signOut')}
            </Button>
          </span>
        )}
      </header>
      <main id="main" className="portal__main">
        {exchange.isPending ? (
          <Loading label={t('vp.signingIn')} />
        ) : !signedIn ? (
          <SignIn problem={exchange.error instanceof ApiProblem ? exchange.error.detail : undefined} onCode={(c) => exchange.mutate(c)} />
        ) : me.isError ? (
          <ErrorState error={me.error} onRetry={signOut} title={t('vp.sessionEnded')} />
        ) : (
          <Outlet />
        )}
      </main>
    </div>
  );
}

function SignIn({ problem, onCode }: { problem?: string; onCode: (code: string) => void }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const [v, setV] = useState({
    organisation: params.get('org') ?? '',
    email: '',
    code: '',
  });
  const [sent, setSent] = useState(false);
  const link = useMutation({
    mutationFn: async () =>
      (
        await portal('/sign-in-link', {
          method: 'POST',
          body: JSON.stringify({
            organisation: v.organisation.trim().toLowerCase(),
            email: v.email.trim(),
          }),
        })
      ).body,
    onSuccess: () => setSent(true),
  });
  return (
    <div className="portal__card">
      <PageHeader title={t('vp.signInTitle')} intro={t('vp.signInIntro')} />
      {problem && <Banner tone="critical">{problem}</Banner>}
      {sent ? (
        <Banner>{t('vp.linkSent')}</Banner>
      ) : (
        <form
          className="stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (v.organisation.trim() && v.email.includes('@')) link.mutate();
          }}
        >
          {link.error instanceof ApiProblem && <Banner tone="critical">{link.error.detail}</Banner>}
          <TextField
            label={t('vp.organisation')}
            required
            value={v.organisation}
            onChange={(e) => setV({ ...v, organisation: e.target.value })}
            hint={t('vp.organisationHint')}
            autoComplete="organization"
          />
          <TextField label={t('vp.email')} type="email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} autoComplete="email" />
          <div className="form-actions">
            <Button type="submit" variant="primary" busy={link.isPending}>
              {t('vp.sendLink')}
            </Button>
          </div>
        </form>
      )}
      <form
        className="stack"
        style={{ marginTop: 24 }}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (v.code.trim().length >= 20) onCode(v.code.trim());
        }}
      >
        <TextField label={t('vp.code')} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} hint={t('vp.codeHint')} autoComplete="one-time-code" />
        <div className="form-actions">
          <Button type="submit">{t('vp.useCode')}</Button>
        </div>
      </form>
    </div>
  );
}

export function PortalListPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const list = useQuery({
    queryKey: ['vendor-portal', 'assessments'],
    queryFn: async () => (await portal<PortalAssessmentRow[]>('/assessments')).body,
  });
  return (
    <>
      <PageHeader title={t('vp.listTitle')} intro={t('vp.listIntro')} />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t('vp.none')} body={t('vp.noneBody')} />
      ) : (
        <ul className="plain rows">
          {list.data.map((a) => (
            <li key={a.id}>
              <span>
                <Link to={`/vendor/assessments/${a.id}`} style={{ fontWeight: 600 }}>
                  {a.questionnaire}
                </Link>
                <span className="t__sub">
                  <span className="num">{a.assessmentNo}</span> · {t('vp.dueBy', { date: f.date(a.dueDate) })}
                </span>
              </span>
              <span>{t(`vp.status.${a.status}`)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const shown = (q: Question, a: Record<string, unknown>) => !q.showIf || a[q.showIf.question] === q.showIf.equals;
const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

export function PortalAssessmentPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const nav = useNavigate();
  const qc = useQueryClient();
  const a = useQuery({
    queryKey: ['vendor-portal', 'assessment', id],
    queryFn: async () => (await portal<PortalAssessment>(`/assessments/${id}`)).body,
  });
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [version, setVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (a.data) {
      setAnswers(a.data.answers);
      setVersion(a.data.version);
      setDirty(false);
    }
  }, [a.data]);
  const fail = (e: unknown) => {
    const p = e instanceof ApiProblem ? e : null;
    const list = (p?.body.problems as { question: string; message: string }[] | undefined) ?? [];
    setProblems(Object.fromEntries(list.map((x) => [x.question, x.message])));
    setMessage(p?.status === 412 ? t('vp.changedElsewhere') : (p?.detail ?? (e as Error).message));
  };
  const payload = () => {
    // Answers to questions that are not asked any more are cleared, so they don't count.
    const def = a.data!.questionnaire;
    const out: Record<string, unknown> = {};
    for (const q of def.sections.flatMap((s) => s.questions)) if (!empty(answers[q.id]) && shown(q, answers)) out[q.id] = answers[q.id];
    return out;
  };
  const save = useMutation({
    mutationFn: async () =>
      (
        await portal<{ version: number }>(`/assessments/${id}/answers`, {
          method: 'PUT',
          ifMatch: version,
          body: JSON.stringify({ answers: payload() }),
        })
      ).body,
    onSuccess: (r) => {
      setVersion(r.version);
      setDirty(false);
      setProblems({});
      setMessage(t('vp.saved'));
    },
    onError: fail,
  });
  const submit = useMutation({
    mutationFn: async () => {
      let v = version;
      if (dirty)
        v = (
          await portal<{ version: number }>(`/assessments/${id}/answers`, {
            method: 'PUT',
            ifMatch: version,
            body: JSON.stringify({ answers: payload() }),
          })
        ).body.version;
      return (
        await portal(`/assessments/${id}/submit`, {
          method: 'POST',
          ifMatch: v,
        })
      ).body;
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['vendor-portal'] });
      nav('/vendor', { replace: true });
    },
    onError: async (e) => {
      fail(e);
      await a.refetch();
    },
  });
  if (a.isPending) return <Loading />;
  if (a.isError) return <ErrorState error={a.error} onRetry={() => void a.refetch()} />;
  const x = a.data;
  const editable = x.status === 'sent';
  const all = x.questionnaire.sections.flatMap((s) => s.questions).filter((q) => shown(q, answers));
  const missing = all.filter((q) => q.required && empty(answers[q.id])).length;
  const set = (qid: string, v: unknown) => {
    setAnswers({ ...answers, [qid]: v });
    setDirty(true);
    setMessage('');
    if (problems[qid]) setProblems(Object.fromEntries(Object.entries(problems).filter(([k]) => k !== qid)));
  };
  return (
    <>
      <PageHeader
        back={<Link to="/vendor">{t('vp.listTitle')}</Link>}
        title={x.assessmentNo}
        intro={
          <>
            {t('vp.dueBy', { date: f.date(x.dueDate) })} · {t(`vp.status.${x.status}`)}
          </>
        }
      />
      {x.returnedWithNote && editable && <Banner>{t('vp.returned', { note: x.returnedWithNote })}</Banner>}
      {!editable && <Banner>{t('vp.submittedNote')}</Banner>}
      {message && (
        <p role="status" className={Object.keys(problems).length || message !== t('vp.saved') ? 'tag-late' : 'muted'}>
          {message}
        </p>
      )}
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (editable) submit.mutate();
        }}
      >
        <div className="stack">
          {x.questionnaire.sections.map((s) => (
            <section key={s.id} className="panel" aria-labelledby={`ps-${s.id}`}>
              <h2 id={`ps-${s.id}`} className="panel__title">
                {s.title}
              </h2>
              <div className="stack">
                {s.questions
                  .filter((q) => shown(q, answers))
                  .map((q) => (
                    <PortalQuestion key={q.id} q={q} value={answers[q.id]} error={problems[q.id]} disabled={!editable} onChange={(v) => set(q.id, v)} />
                  ))}
              </div>
            </section>
          ))}
        </div>
        {editable && (
          <div className="form-actions portal__actions">
            <span className="muted">{missing ? t('vp.left', { count: missing }) : t('vp.allAnswered')}</span>
            <Button busy={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>
              {t('vp.saveProgress')}
            </Button>
            <Button type="submit" variant="primary" busy={submit.isPending}>
              {t('vp.submit')}
            </Button>
          </div>
        )}
      </form>
    </>
  );
}

function PortalQuestion({ q, value, error, disabled, onChange }: { q: Question; value: unknown; error?: string; disabled: boolean; onChange: (v: unknown) => void }) {
  const { t } = useTranslation();
  const hint = q.guidance;
  const label = `${q.text}${q.required ? '' : ` ${t('field.optional')}`}`;
  if (q.type === 'text')
    return (
      <TextAreaField
        label={q.text}
        required={q.required}
        rows={3}
        maxLength={10000}
        disabled={disabled}
        value={(value as string) ?? ''}
        onChange={(e) => onChange(e.target.value)}
        hint={hint}
        error={error}
      />
    );
  if (q.type === 'number')
    return (
      <TextField
        label={q.text}
        required={q.required}
        type="number"
        disabled={disabled}
        value={value === undefined ? '' : String(value)}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        hint={hint}
        error={error}
      />
    );
  if (q.type === 'date')
    return (
      <TextField
        label={q.text}
        required={q.required}
        type="date"
        disabled={disabled}
        value={(value as string) ?? ''}
        onChange={(e) => onChange(e.target.value || undefined)}
        hint={hint}
        error={error}
      />
    );
  const opts =
    q.type === 'yes_no'
      ? [
          { value: 'true', label: t('field.yes') },
          { value: 'false', label: t('vp.no') },
        ]
      : (q.options ?? []).map((o) => ({ value: o.value, label: o.label }));
  const multi = q.type === 'multi';
  const picked = multi ? ((value as string[]) ?? []) : value === undefined ? [] : [String(value)];
  return (
    <fieldset className="checks" aria-describedby={error ? `${q.id}-err` : undefined} aria-invalid={error ? true : undefined}>
      <legend>{label}</legend>
      {hint && <p className="field__hint">{hint}</p>}
      {opts.map((o) => (
        <label key={o.value} className="check">
          <input
            type={multi ? 'checkbox' : 'radio'}
            name={q.id}
            disabled={disabled}
            checked={picked.includes(o.value)}
            onChange={(e) => {
              if (multi) onChange(e.target.checked ? [...picked, o.value] : picked.filter((p) => p !== o.value));
              else onChange(q.type === 'yes_no' ? o.value === 'true' : o.value);
            }}
          />
          <span>{o.label}</span>
        </label>
      ))}
      {error && (
        <p id={`${q.id}-err`} className="field__error">
          {error}
        </p>
      )}
    </fieldset>
  );
}
