import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { keys, useNotifications, usePreferences, useTemplates } from '../../api/admin-queries';
import type { NotificationItem, NotificationPreference } from '../../api/models';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Tabs } from '../../ui/Tabs';
import { pretty } from './WorkPage';

/** Email links point at API-style paths; map them to the app's screens. */
export function screenFor(n: NotificationItem): string | null {
  const p = n.payload;
  if (n.templateCode.startsWith('approval.') && typeof p.objectId === 'string') {
    // Plans and policy versions are approved on their own pages, not through the workflow inbox.
    if (p.objectType === 'AUDIT_PLAN') return `/audit/plans/${p.objectId}`;
    if (p.objectType === 'POLICY') return `/policies/${p.objectId}`;
  }
  if (n.templateCode.startsWith('approval.')) return '/work';
  if (typeof p.findingId === 'string' && n.templateCode.startsWith('audit.')) return `/audit/findings/${p.findingId}`;
  if (typeof p.engagementId === 'string') return `/audit/engagements/${p.engagementId}`;
  if (n.templateCode === 'policy.attestation_requested') return '/policies/confirm';
  if (typeof p.policyId === 'string') return `/policies/${p.policyId}`;
  if (typeof p.riskId === 'string') return `/risks/${p.riskId}`;
  if (n.templateCode.startsWith('work.')) return typeof p.userId === 'string' ? `/admin/people/${p.userId}` : '/work?tab=held';
  if (n.templateCode.startsWith('delegation.')) return '/work?tab=away';
  if (n.templateCode.startsWith('webhook.')) return '/admin/integrations';
  if (n.templateCode.startsWith('project.escalation_') && typeof p.id === 'string') return `/projects/escalations/${p.id}`;
  if (n.templateCode === 'esg.data_requested') return '/work?tab=esg';
  if (n.templateCode.startsWith('esg.value_') && typeof p.id === 'string') return `/esg/values/${p.id}`;
  if (n.templateCode.startsWith('tenant.key_')) return '/admin/keys';
  if (n.templateCode.startsWith('config.promotion_')) return typeof p.id === 'string' ? `/admin/promotions/${p.id}` : '/admin/promotions';
  if (n.path?.startsWith('/')) return null;
  return null;
}

function List() {
  const { t } = useTranslation();
  const f = useFormat();
  const navigate = useNavigate();
  const list = useNotifications();
  const read = useApiMutation({ fn: async (id: string) => data(await api.POST('/v1/notifications/{id}/read', { params: { path: { id } } })), invalidate: [keys.notifications] });
  const readAll = useApiMutation({ fn: async () => data(await api.POST('/v1/notifications/read-all')), invalidate: [keys.notifications], success: t('notif.allRead') });
  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  const items = list.data.items;
  const unread = items.filter((n) => !n.readAt).length;
  return (
    <>
      <div className="section-head" style={{ marginBottom: 12 }}>
        <p className="muted">{t('notif.unread', { count: unread })}</p>
        {unread > 0 && (
          <Button size="small" onClick={() => readAll.mutate(undefined)} busy={readAll.isPending}>
            {t('notif.markAll')}
          </Button>
        )}
      </div>
      <DataTable
        caption={t('notif.title')}
        rows={items}
        rowKey={(n) => n.id}
        empty={<Empty title={t('notif.none')} body={t('notif.noneBody')} />}
        columns={[
          {
            key: 'msg',
            header: t('notif.message'),
            width: '65%',
            render: (n) => {
              const to = screenFor(n);
              const open = () => {
                if (!n.readAt) read.mutate(n.id);
                if (to) navigate(to);
              };
              return (
                <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                  <span aria-hidden="true" style={{ marginTop: 8, width: 8, height: 8, borderRadius: 4, flex: 'none', background: n.readAt ? 'transparent' : 'var(--accent)' }} />
                  <div>
                    {to ? (
                      <button type="button" className="linkish" onClick={open} style={{ fontWeight: n.readAt ? 500 : 700 }}>
                        {n.subject}
                      </button>
                    ) : (
                      <span style={{ fontWeight: n.readAt ? 500 : 700 }}>{n.subject}</span>
                    )}
                    {!n.readAt && <span className="visually-hidden">, {t('notif.unreadOne')}</span>}
                    <span className="t__sub">{n.text}</span>
                  </div>
                </div>
              );
            },
          },
          { key: 'when', header: t('notif.when'), render: (n) => <span className="num">{`${f.shortDate(n.createdAt)} ${f.time(n.createdAt)}`}</span> },
          {
            key: 'act',
            header: t('home.action'),
            hideHeader: true,
            align: 'end',
            render: (n) =>
              n.readAt ? null : (
                <Button size="small" variant="quiet" onClick={() => read.mutate(n.id)} aria-label={`${t('notif.markRead')}: ${n.subject}`}>
                  {t('notif.markRead')}
                </Button>
              ),
          },
        ]}
      />
    </>
  );
}

const CHOICES: NotificationPreference['email'][] = ['immediate', 'digest', 'off'];

function Preferences() {
  const { t } = useTranslation();
  const templates = useTemplates();
  const prefs = usePreferences();
  const [draft, setDraft] = useState<Record<string, NotificationPreference['email']>>({});
  useEffect(() => {
    if (prefs.data) setDraft(Object.fromEntries(prefs.data.map((p) => [p.templateCode, p.email])));
  }, [prefs.data]);
  const save = useApiMutation({
    fn: async () => data(await api.PUT('/v1/me/notification-preferences', { body: { preferences: Object.entries(draft).map(([templateCode, email]) => ({ templateCode, email })) } })),
    invalidate: [keys.prefs],
    success: t('notif.prefsSaved'),
  });
  if (templates.isPending || prefs.isPending) return <Loading />;
  if (templates.isError) return <ErrorState error={templates.error} />;
  const all = draft['*'];
  const groups = new Map<string, typeof templates.data>();
  for (const tpl of templates.data) groups.set(tpl.code.split('.')[0]!, [...(groups.get(tpl.code.split('.')[0]!) ?? []), tpl]);

  const choice = (code: string, value: NotificationPreference['email'] | undefined, inherit: string | undefined, disabled = false) => (
    <select
      className="select"
      style={{ maxWidth: 220 }}
      aria-label={t('notif.emailFor', { what: code === '*' ? t('notif.everything') : pretty(code) })}
      value={value ?? ''}
      disabled={disabled}
      onChange={(e) =>
        setDraft((d) => {
          const next = { ...d };
          if (e.target.value) next[code] = e.target.value as NotificationPreference['email'];
          else delete next[code];
          return next;
        })
      }
    >
      <option value="">{code === '*' ? t('notif.platformDefault') : t('notif.inherit', { value: t(`notif.choice.${inherit}`) })}</option>
      {CHOICES.map((c) => (
        <option key={c} value={c}>
          {t(`notif.choice.${c}`)}
        </option>
      ))}
    </select>
  );

  return (
    <Section
      title={t('notif.prefs')}
      actions={
        <Button variant="primary" onClick={() => save.mutate(undefined)} busy={save.isPending}>
          {t('notif.savePrefs')}
        </Button>
      }
    >
      <p className="muted" style={{ maxWidth: '70ch', marginBottom: 16 }}>
        {t('notif.prefsIntro')}
      </p>
      {save.formError && (
        <p className="form-error" role="alert" style={{ marginBottom: 16 }}>
          {save.formError}
        </p>
      )}
      <div className="panel" style={{ display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <b>{t('notif.everything')}</b>
          {choice('*', all, undefined)}
        </div>
      </div>
      {[...groups.entries()].map(([group, list]) => (
        <div key={group} style={{ marginTop: 24 }}>
          <h3 style={{ marginBottom: 8 }}>{t(`notif.group.${group}`, { defaultValue: pretty(group) })}</h3>
          <table className="t">
            <caption className="visually-hidden">{t(`notif.group.${group}`, { defaultValue: pretty(group) })}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: '60%' }}>
                  {t('notif.kind')}
                </th>
                <th scope="col">{t('notif.email')}</th>
              </tr>
            </thead>
            <tbody>
              {list!.map((tpl) => {
                const inherit = draft[`${group}.*`] ?? all ?? (tpl.urgent ? 'immediate' : 'digest');
                return (
                  <tr key={tpl.code}>
                    <td>
                      {t(`notif.code.${tpl.code.replace('.', '_')}`, { defaultValue: pretty(tpl.code.split('.')[1] ?? tpl.code) })}
                      {tpl.urgent && <span className="t__sub">{t('notif.urgentNote')}</span>}
                    </td>
                    <td>{choice(tpl.code, draft[tpl.code], inherit)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
    </Section>
  );
}

export function NotificationsPage() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t('notif.title')} intro={t('notif.intro')} back={<Link to="/work">{t('nav.myWork')}</Link>} />
      <Tabs
        label={t('notif.title')}
        tabs={[
          { id: 'list', label: t('notif.inbox'), content: <List /> },
          { id: 'prefs', label: t('notif.prefs'), content: <Preferences /> },
        ]}
      />
    </>
  );
}
