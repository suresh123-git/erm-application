import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { keys, useChannels, useConnectors, useDeliveries, useTemplates, useWebhooks } from '../../api/admin-queries';
import type { ChatChannel, Connector, Webhook } from '../../api/models';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { SelectField, TextField } from '../../ui/Field';
import { FormDialog, PageHeader, SecretOnce, Section, Switch } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState } from '../../ui/States';


const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;

function ConnectorDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<'jira' | 'servicenow'>('jira');
  const [v, setV] = useState({ name: '', url: '', user: '', key: '', type: '', group: '', minSeverity: 'high', apiToken: '' });
  const m = useApiMutation({
    fn: async () =>
      data<Connector>(
        await api.POST('/v1/connectors', {
          body: (kind === 'jira'
            ? { kind, name: v.name.trim(), apiToken: v.apiToken, settings: { baseUrl: v.url.trim(), email: v.user.trim(), projectKey: v.key.trim(), issueType: v.type.trim() || undefined, minSeverity: v.minSeverity } }
            : { kind, name: v.name.trim(), apiToken: v.apiToken, settings: { instanceUrl: v.url.trim(), username: v.user.trim(), table: v.type.trim() || undefined, assignmentGroup: v.group.trim() || undefined, minSeverity: v.minSeverity } }) as never,
        }),
      ),
    invalidate: [keys.connectors],
    success: t('admin.connectorAdded'),
    onDone: onClose,
  });
  const fe = (k: string) => m.fieldErrors[`settings.${k}`] ?? m.fieldErrors[k];
  return (
    <FormDialog open title={t('admin.connectorNew')} description={t('admin.connectorIntro')} submitLabel={t('admin.connectorAdd')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => m.mutate(undefined)}>
      <div className="form-row">
        <SelectField
          label={t('admin.connectorKind')}
          options={[
            { value: 'jira', label: 'Jira' },
            { value: 'servicenow', label: 'ServiceNow' },
          ]}
          value={kind}
          onChange={(e) => setKind(e.target.value as 'jira' | 'servicenow')}
        />
        <TextField label={t('admin.connectorName')} required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={m.fieldErrors.name} />
      </div>
      <TextField label={kind === 'jira' ? t('admin.jiraUrl') : t('admin.snowUrl')} type="url" required placeholder="https://" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} error={fe(kind === 'jira' ? 'baseUrl' : 'instanceUrl')} />
      <div className="form-row">
        <TextField label={kind === 'jira' ? t('admin.jiraEmail') : t('admin.snowUser')} required value={v.user} onChange={(e) => setV({ ...v, user: e.target.value })} error={fe(kind === 'jira' ? 'email' : 'username')} />
        <TextField label={t('admin.connectorToken')} type="password" autoComplete="new-password" required hint={t('admin.connectorTokenHint')} value={v.apiToken} onChange={(e) => setV({ ...v, apiToken: e.target.value })} error={m.fieldErrors.apiToken} />
      </div>
      {kind === 'jira' ? (
        <div className="form-row">
          <TextField label={t('admin.jiraProject')} required value={v.key} onChange={(e) => setV({ ...v, key: e.target.value.toUpperCase() })} error={fe('projectKey')} />
          <TextField label={t('admin.jiraType')} placeholder="Task" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value })} />
        </div>
      ) : (
        <div className="form-row">
          <TextField label={t('admin.snowTable')} placeholder="incident" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value })} />
          <TextField label={t('admin.snowGroup')} value={v.group} onChange={(e) => setV({ ...v, group: e.target.value })} />
        </div>
      )}
      <SelectField label={t('admin.minSeverity')} hint={t('admin.minSeverityHint')} options={SEVERITIES.map((s) => ({ value: s, label: t(`severity.${s}`) }))} value={v.minSeverity} onChange={(e) => setV({ ...v, minSeverity: e.target.value })} />
    </FormDialog>
  );
}

function Connectors({ canChange }: { canChange: boolean }) {
  const { t } = useTranslation();
  const f = useFormat();
  const list = useConnectors();
  const [adding, setAdding] = useState(false);
  const toggle = useApiMutation({
    fn: async ({ id, active }: { id: string; active: boolean }) => data(await api.POST('/v1/connectors/{id}/active', { params: { path: { id } }, body: { active } })),
    invalidate: [keys.connectors],
    success: t('admin.connectorSaved'),
  });
  return (
    <Section title={t('admin.connectors')} actions={canChange && <Button onClick={() => setAdding(true)}>{t('admin.connectorNew')}</Button>}>
      <p className="muted" style={{ marginBottom: 12, maxWidth: '70ch' }}>
        {t('admin.connectorsIntro')}
      </p>
      {list.isError ? (
        <ErrorState error={list.error} />
      ) : (
        <DataTable
          caption={t('admin.connectors')}
          loading={list.isPending}
          rows={list.data ?? []}
          rowKey={(c) => c.id}
          empty={<Empty title={t('admin.connectorsNone')} body={t('admin.connectorsNoneBody')} />}
          columns={[
            { key: 'name', header: t('admin.connectorName'), render: (c) => (<><b>{c.name}</b><span className="t__sub">{c.kind === 'jira' ? 'Jira' : 'ServiceNow'}</span></>) },
            { key: 'last', header: t('admin.lastRun'), render: (c) => (c.lastError ? <span style={{ color: 'var(--danger)' }}>{c.lastError}</span> : c.lastRunAt ? `${f.shortDate(c.lastRunAt)} ${f.time(c.lastRunAt)}` : t('admin.never')) },
            {
              key: 'on',
              header: t('admin.on'),
              render: (c) => <Switch label={c.active ? t('admin.on') : t('admin.off')} checked={c.active} disabled={!canChange || toggle.isPending} onChange={(active) => toggle.mutate({ id: c.id, active })} />,
            },
          ]}
        />
      )}
      {adding && <ConnectorDialog onClose={() => setAdding(false)} />}
    </Section>
  );
}

function WebhookDialog({ hook, onClose, onSecret }: { hook?: Webhook; onClose: () => void; onSecret: (s: { name: string; secret: string }) => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({ url: hook?.url ?? '', events: (hook?.eventTypes ?? ['*']).join(', '), description: hook?.description ?? '' });
  const events = v.events.split(',').map((s) => s.trim()).filter(Boolean);
  const m = useApiMutation({
    fn: async () =>
      hook
        ? data<Webhook>(await api.PATCH('/v1/webhooks/{id}', { params: { path: { id: hook.id } }, headers: ifMatch(hook.version), body: { url: v.url.trim(), eventTypes: events, description: v.description } }))
        : data<Webhook>(await api.POST('/v1/webhooks', { body: { url: v.url.trim(), eventTypes: events, description: v.description || undefined } })),
    invalidate: [keys.webhooks],
    success: hook ? t('admin.webhookSaved') : t('admin.webhookAdded'),
    onDone: (w) => {
      if (w.secret) onSecret({ name: w.url, secret: w.secret });
      onClose();
    },
  });
  return (
    <FormDialog open title={hook ? t('admin.webhookEdit') : t('admin.webhookNew')} description={t('admin.webhookIntro')} submitLabel={hook ? t('action.save') : t('admin.webhookAdd')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => m.mutate(undefined)}>
      <TextField label={t('admin.webhookUrl')} type="url" required placeholder="https://" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} error={m.fieldErrors.url} />
      <TextField label={t('admin.webhookEvents')} hint={t('admin.webhookEventsHint')} required value={v.events} onChange={(e) => setV({ ...v, events: e.target.value })} error={Object.entries(m.fieldErrors).find(([k]) => k.startsWith('eventTypes'))?.[1]} />
      <TextField label={t('admin.webhookDescription')} maxLength={500} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
    </FormDialog>
  );
}

function Deliveries({ hook, onClose }: { hook: Webhook; onClose: () => void }) {
  const { t } = useTranslation();
  const f = useFormat();
  const list = useDeliveries(hook.id);
  return (
    <FormDialog open title={t('admin.deliveries')} description={hook.url} submitLabel={t('admin.close')} onClose={onClose} onSubmit={onClose}>
      <DataTable
        caption={t('admin.deliveries')}
        loading={list.isPending}
        rows={list.data ?? []}
        rowKey={(d) => d.id}
        empty={<Empty title={t('admin.deliveriesNone')} />}
        columns={[
          { key: 'event', header: t('admin.event'), render: (d) => <span className="num">{d.eventType}</span> },
          { key: 'status', header: t('work.state'), render: (d) => (d.status === 'delivered' ? <SeverityChip status band="LOW" label={t('admin.delivered')} /> : d.status === 'dead' ? <SeverityChip status band="CRITICAL" label={t('admin.dead')} /> : t('admin.retrying', { n: d.attempts })) },
          { key: 'when', header: t('notif.when'), render: (d) => `${f.shortDate(d.createdAt)} ${f.time(d.createdAt)}` },
        ]}
      />
    </FormDialog>
  );
}

function Webhooks({ canChange }: { canChange: boolean }) {
  const { t } = useTranslation();
  const list = useWebhooks();
  const [dialog, setDialog] = useState<{ hook?: Webhook } | null>(null);
  const [secret, setSecret] = useState<{ name: string; secret: string } | null>(null);
  const [log, setLog] = useState<Webhook | null>(null);
  const toggle = useApiMutation({
    fn: async (w: Webhook) => data(await api.PATCH('/v1/webhooks/{id}', { params: { path: { id: w.id } }, headers: ifMatch(w.version), body: { active: !w.active } })),
    invalidate: [keys.webhooks],
    success: t('admin.webhookSaved'),
  });
  const test = useApiMutation({ fn: async (id: string) => data(await api.POST('/v1/webhooks/{id}/test', { params: { path: { id } } })), success: t('admin.webhookTestSent') });
  const rotate = useApiMutation({
    fn: async (w: Webhook) => data<{ secret: string }>(await api.POST('/v1/webhooks/{id}/rotate-secret', { params: { path: { id: w.id } } })),
    invalidate: [keys.webhooks],
    onDone: (r, w) => setSecret({ name: w.url, secret: r.secret }),
  });
  return (
    <Section title={t('admin.webhooks')} actions={canChange && <Button onClick={() => setDialog({})}>{t('admin.webhookNew')}</Button>}>
      <p className="muted" style={{ marginBottom: 12, maxWidth: '70ch' }}>
        {t('admin.webhooksIntro')}
      </p>
      {secret && (
        <div style={{ marginBottom: 16 }}>
          <SecretOnce label={t('admin.webhookSecret', { url: secret.name })} value={secret.secret} note={t('admin.secretOnce')} />
        </div>
      )}
      {(test.formError || rotate.formError || toggle.formError) && (
        <p className="form-error" role="alert" style={{ marginBottom: 12 }}>
          {test.formError ?? rotate.formError ?? toggle.formError}
        </p>
      )}
      {list.isError ? (
        <ErrorState error={list.error} />
      ) : (
        <DataTable
          caption={t('admin.webhooks')}
          loading={list.isPending}
          rows={list.data ?? []}
          rowKey={(w) => w.id}
          empty={<Empty title={t('admin.webhooksNone')} body={t('admin.webhooksNoneBody')} />}
          columns={[
            { key: 'url', header: t('admin.webhookUrl'), width: '40%', render: (w) => (<><span className="num" style={{ overflowWrap: 'anywhere' }}>{w.url}</span><span className="t__sub">{w.eventTypes.join(', ')}</span></>) },
            { key: 'state', header: t('work.state'), render: (w) => (w.disabledReason ? <SeverityChip status band="CRITICAL" label={t('admin.webhookDisabled')} /> : w.active ? <SeverityChip status band="LOW" label={t('admin.on')} /> : t('admin.off')) },
            {
              key: 'act',
              header: t('home.action'),
              hideHeader: true,
              align: 'end',
              render: (w) => (
                <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <Button size="small" variant="quiet" onClick={() => setLog(w)}>{t('admin.deliveries')}</Button>
                  {canChange && (
                    <>
                      <Button size="small" variant="quiet" onClick={() => test.mutate(w.id)}>{t('admin.webhookTest')}</Button>
                      <Button size="small" variant="quiet" onClick={() => setDialog({ hook: w })}>{t('admin.edit')}</Button>
                      <Button size="small" variant="quiet" onClick={() => rotate.mutate(w)}>{t('admin.rotate')}</Button>
                      <Button size="small" variant="quiet" onClick={() => toggle.mutate(w)}>{w.active ? t('admin.turnOff') : t('admin.turnOn')}</Button>
                    </>
                  )}
                </div>
              ),
            },
          ]}
        />
      )}
      {dialog && <WebhookDialog hook={dialog.hook} onClose={() => setDialog(null)} onSecret={setSecret} />}
      {log && <Deliveries hook={log} onClose={() => setLog(null)} />}
    </Section>
  );
}

function Channels({ canChange }: { canChange: boolean }) {
  const { t } = useTranslation();
  const list = useChannels();
  const templates = useTemplates();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ChatChannel | null>(null);
  const [v, setV] = useState({ kind: 'teams' as 'teams' | 'slack', name: '', url: '', templates: '*' });
  const create = useApiMutation({
    fn: async () => data(await api.POST('/v1/chat-channels', { body: { kind: v.kind, name: v.name.trim(), url: v.url.trim(), templates: v.templates.split(',').map((s) => s.trim()).filter(Boolean) } })),
    invalidate: [keys.channels],
    success: t('admin.channelAdded'),
    onDone: () => setAdding(false),
  });
  const remove = useApiMutation({ fn: async (id: string) => data(await api.DELETE('/v1/chat-channels/{id}', { params: { path: { id } } })), invalidate: [keys.channels], success: t('admin.channelRemoved'), onDone: () => setRemoving(null) });
  return (
    <Section title={t('admin.channels')} actions={canChange && <Button onClick={() => setAdding(true)}>{t('admin.channelNew')}</Button>}>
      <p className="muted" style={{ marginBottom: 12, maxWidth: '70ch' }}>
        {t('admin.channelsIntro')}
      </p>
      <DataTable
        caption={t('admin.channels')}
        loading={list.isPending}
        rows={list.data ?? []}
        rowKey={(c) => c.id}
        empty={<Empty title={t('admin.channelsNone')} body={t('admin.channelsNoneBody')} />}
        columns={[
          { key: 'name', header: t('admin.connectorName'), render: (c) => (<><b>{c.name}</b><span className="t__sub">{c.kind === 'teams' ? 'Microsoft Teams' : 'Slack'}</span></>) },
          { key: 'tpl', header: t('admin.channelTemplates'), render: (c) => c.templates.join(', ') },
          {
            key: 'act',
            header: t('home.action'),
            hideHeader: true,
            align: 'end',
            render: (c) =>
              canChange && (
                <Button size="small" variant="quiet" onClick={() => setRemoving(c)} aria-label={`${t('admin.remove')}: ${c.name}`}>
                  {t('admin.remove')}
                </Button>
              ),
          },
        ]}
      />
      <FormDialog open={adding} title={t('admin.channelNew')} submitLabel={t('admin.channelAdd')} busy={create.isPending} error={create.formError} onClose={() => setAdding(false)} onSubmit={() => create.mutate(undefined)}>
        <div className="form-row">
          <SelectField
            label={t('admin.connectorKind')}
            options={[
              { value: 'teams', label: 'Microsoft Teams' },
              { value: 'slack', label: 'Slack' },
            ]}
            value={v.kind}
            onChange={(e) => setV({ ...v, kind: e.target.value as 'teams' | 'slack' })}
          />
          <TextField label={t('admin.connectorName')} required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={create.fieldErrors.name} />
        </div>
        <TextField label={t('admin.channelUrl')} hint={t('admin.channelUrlHint')} type="url" required placeholder="https://" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} error={create.fieldErrors.url} />
        <TextField
          label={t('admin.channelTemplates')}
          hint={t('admin.channelTemplatesHint', { examples: (templates.data ?? []).slice(0, 3).map((x) => x.code).join(', ') })}
          required
          value={v.templates}
          onChange={(e) => setV({ ...v, templates: e.target.value })}
        />
      </FormDialog>
      <FormDialog open={!!removing} danger title={t('admin.channelRemoveTitle', { name: removing?.name ?? '' })} submitLabel={t('admin.remove')} busy={remove.isPending} error={remove.formError} onClose={() => setRemoving(null)} onSubmit={() => removing && remove.mutate(removing.id)}>
        <span />
      </FormDialog>
    </Section>
  );
}

/** Integrations (UAD-07) and chat channels (UAD-08). */
export function IntegrationsPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  const canChange = p.can('INTEGRATION', 'CHANGE');
  return (
    <>
      <PageHeader title={t('admin.s.integrations')} intro={t('admin.integrationsIntro')} />
      <Connectors canChange={canChange} />
      <Webhooks canChange={canChange} />
      <Channels canChange={canChange} />
      <Section title={t('admin.hris')}>
        <p className="muted" style={{ maxWidth: '70ch' }}>
          {t('admin.hrisIntro', { url: `${window.location.origin}/v1/integrations/hris/users` })}
        </p>
      </Section>
    </>
  );
}

