import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { byId, keys, useOrgTree, useSaml, useScimTokens, useTenantSecurity } from '../../api/admin-queries';
import type { ScimToken, TenantSecurity } from '../../api/models';
import { useMe } from '../../api/queries';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Facts, FormDialog, PageHeader, SecretOnce, Section, Switch } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { orgOptions } from './People';

function Saml() {
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const saml = useSaml();
  const perms = usePermissions();
  const canChange = perms.can('TENANT', 'SECURITY');
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [v, setV] = useState({ idpEntityId: '', ssoUrl: '', certs: '', subjectAttribute: '' });
  const code = me.data?.tenant.code ?? '<code>';
  const base = `${window.location.origin}/v1/auth/saml/${code}`;
  const put = useApiMutation({
    fn: async () =>
      data(
        await api.PUT('/v1/tenant/saml', {
          body: {
            idpEntityId: v.idpEntityId.trim(),
            ssoUrl: v.ssoUrl.trim(),
            idpCerts: v.certs.split(/(?=-----BEGIN CERTIFICATE-----)/).map((c) => c.trim()).filter(Boolean),
            subjectAttribute: v.subjectAttribute.trim() || null,
          },
        }),
      ),
    invalidate: [keys.saml],
    success: t('admin.samlSaved'),
    onDone: () => setEditing(false),
  });
  const del = useApiMutation({ fn: async () => data(await api.DELETE('/v1/tenant/saml')), invalidate: [keys.saml], success: t('admin.samlRemoved'), onDone: () => setRemoving(false) });
  if (saml.isPending) return <Loading />;
  if (saml.isError) return <ErrorState error={saml.error} />;
  const s = saml.data;
  return (
    <Section
      title={t('admin.saml')}
      actions={
        canChange && (
          <div style={{ display: 'flex', gap: 12 }}>
            {s && (
              <Button variant="danger" onClick={() => setRemoving(true)}>
                {t('admin.samlRemove')}
              </Button>
            )}
            <Button
              variant="primary"
              onClick={() => {
                setV({ idpEntityId: s?.idpEntityId ?? '', ssoUrl: s?.ssoUrl ?? '', certs: '', subjectAttribute: s?.subjectAttribute ?? '' });
                setEditing(true);
              }}
            >
              {s ? t('admin.samlEdit') : t('admin.samlSetUp')}
            </Button>
          </div>
        )
      }
    >
      <p className="muted" style={{ marginBottom: 16, maxWidth: '70ch' }}>
        {t('admin.samlIntro')}
      </p>
      <div className="panel" style={{ display: 'grid', gap: 20 }}>
        <Facts
          items={[
            [t('admin.samlState'), s ? <SeverityChip key="s" status band="LOW" label={t('admin.samlOn')} /> : <SeverityChip key="s" status band={null} label={t('admin.samlOff')} />],
            ...(s
              ? ([
                  [t('admin.samlIdp'), s.idpEntityId],
                  [t('admin.samlSso'), s.ssoUrl],
                  [t('admin.samlCerts'), t('admin.samlCertCount', { count: s.certCount })],
                  [t('admin.samlUpdated'), f.date(s.updatedAt)],
                ] as [string, string][])
              : []),
          ]}
        />
        <div>
          <p className="field__label">{t('admin.samlForIdp')}</p>
          <Facts
            items={[
              [t('admin.samlEntity'), <span key="e" className="num">{base}</span>],
              [t('admin.samlAcs'), <span key="a" className="num">{`${base}/acs`}</span>],
              [t('admin.samlMetadata'), <span key="m" className="num">{`${base}/metadata`}</span>],
            ]}
          />
        </div>
      </div>
      <FormDialog open={editing} title={s ? t('admin.samlEdit') : t('admin.samlSetUp')} description={t('admin.samlDialogIntro')} submitLabel={t('action.save')} busy={put.isPending} error={put.formError} onClose={() => setEditing(false)} onSubmit={() => put.mutate(undefined)}>
        <TextField label={t('admin.samlIdp')} required value={v.idpEntityId} onChange={(e) => setV({ ...v, idpEntityId: e.target.value })} error={put.fieldErrors.idpEntityId} />
        <TextField label={t('admin.samlSso')} type="url" required placeholder="https://" value={v.ssoUrl} onChange={(e) => setV({ ...v, ssoUrl: e.target.value })} error={put.fieldErrors.ssoUrl} />
        <TextAreaField label={t('admin.samlCertsField')} hint={t('admin.samlCertsHint')} required spellCheck={false} value={v.certs} onChange={(e) => setV({ ...v, certs: e.target.value })} error={put.fieldErrors.idpCerts} />
        <TextField label={t('admin.samlSubject')} hint={t('admin.samlSubjectHint')} value={v.subjectAttribute} onChange={(e) => setV({ ...v, subjectAttribute: e.target.value })} />
      </FormDialog>
      <FormDialog open={removing} danger title={t('admin.samlRemoveTitle')} description={t('admin.samlRemoveIntro')} submitLabel={t('admin.samlRemove')} busy={del.isPending} error={del.formError} onClose={() => setRemoving(false)} onSubmit={() => del.mutate(undefined)}>
        <span />
      </FormDialog>
    </Section>
  );
}

function Mfa() {
  const { t } = useTranslation();
  const sec = useTenantSecurity();
  const perms = usePermissions();
  const canChange = perms.can('TENANT', 'SECURITY');
  const [acr, setAcr] = useState('');
  useEffect(() => setAcr((sec.data?.mfaAcrValues ?? []).join(', ')), [sec.data]);
  const save = useApiMutation({
    fn: async (body: Partial<TenantSecurity>) => data(await api.PUT('/v1/tenant/security', { body })),
    invalidate: [keys.security],
    success: t('admin.mfaSaved'),
  });
  if (sec.isPending) return <Loading />;
  if (sec.isError) return <ErrorState error={sec.error} />;
  return (
    <Section title={t('admin.mfa')}>
      <p className="muted" style={{ marginBottom: 16, maxWidth: '70ch' }}>
        {t('admin.mfaIntro')}
      </p>
      {save.formError && (
        <p className="form-error" role="alert" style={{ marginBottom: 12 }}>
          {save.formError}
        </p>
      )}
      <div className="panel" style={{ display: 'grid', gap: 16, maxWidth: 640 }}>
        <Switch label={t('admin.mfaRequire')} hint={t('admin.mfaRequireHint')} checked={sec.data.requireMfa} disabled={!canChange || save.isPending} onChange={(requireMfa) => save.mutate({ requireMfa })} />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ mfaAcrValues: acr.split(',').map((s) => s.trim()).filter(Boolean) });
          }}
          style={{ display: 'grid', gap: 12 }}
        >
          <TextField label={t('admin.mfaAcr')} hint={t('admin.mfaAcrHint')} disabled={!canChange} value={acr} onChange={(e) => setAcr(e.target.value)} />
          {canChange && (
            <div>
              <Button type="submit" busy={save.isPending}>
                {t('action.save')}
              </Button>
            </div>
          )}
        </form>
      </div>
    </Section>
  );
}

function Scim() {
  const { t } = useTranslation();
  const f = useFormat();
  const tokens = useScimTokens();
  const units = byId(useOrgTree().data);
  const org = useOrgTree();
  const perms = usePermissions();
  const canChange = perms.can('IAM_USER', 'PROVISION');
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<ScimToken | null>(null);
  const [revoking, setRevoking] = useState<ScimToken | null>(null);
  const [v, setV] = useState({ name: '', subjectFrom: 'userName', defaultOrgUnitId: '', manageRoles: false, expiresInDays: '365' });
  const create = useApiMutation({
    fn: async () =>
      data<ScimToken>(
        await api.POST('/v1/scim-tokens', {
          body: { name: v.name.trim(), subjectFrom: v.subjectFrom as 'userName' | 'externalId', defaultOrgUnitId: v.defaultOrgUnitId, manageRoles: v.manageRoles, expiresInDays: Number(v.expiresInDays) },
        }),
      ),
    invalidate: [keys.scim],
    onDone: (tok) => {
      setAdding(false);
      setCreated(tok);
    },
  });
  const revoke = useApiMutation({ fn: async (id: string) => data(await api.DELETE('/v1/scim-tokens/{id}', { params: { path: { id } } })), invalidate: [keys.scim], success: t('admin.scimRevoked'), onDone: () => setRevoking(null) });
  return (
    <Section
      title={t('admin.scim')}
      actions={
        canChange && (
          <Button variant="primary" onClick={() => setAdding(true)}>
            {t('admin.scimNew')}
          </Button>
        )
      }
    >
      <p className="muted" style={{ marginBottom: 16, maxWidth: '70ch' }}>
        {t('admin.scimIntro', { url: `${window.location.origin}/v1/scim/v2` })}
      </p>
      {created?.token && (
        <div style={{ marginBottom: 16 }}>
          <SecretOnce label={t('admin.scimToken', { name: created.name })} value={created.token} note={t('admin.secretOnce')} />
        </div>
      )}
      <DataTable
        caption={t('admin.scim')}
        loading={tokens.isPending}
        rows={tokens.data ?? []}
        rowKey={(x) => x.id}
        empty={<Empty title={t('admin.scimNone')} body={t('admin.scimNoneBody')} />}
        columns={[
          { key: 'name', header: t('admin.scimName'), render: (x) => <b>{x.name}</b> },
          { key: 'org', header: t('admin.scimOrg'), render: (x) => units.get(x.defaultOrgUnitId)?.name ?? '—' },
          { key: 'used', header: t('admin.scimUsed'), render: (x) => (x.lastUsedAt ? f.shortDate(x.lastUsedAt) : t('admin.never')) },
          {
            key: 'state',
            header: t('work.state'),
            render: (x) =>
              x.revokedAt ? t('admin.revoked') : new Date(x.expiresAt) < new Date() ? t('admin.expired') : t('admin.validUntil', { date: f.shortDate(x.expiresAt) }),
          },
          {
            key: 'act',
            header: t('home.action'),
            hideHeader: true,
            align: 'end',
            render: (x) =>
              canChange && !x.revokedAt ? (
                <Button size="small" variant="quiet" onClick={() => setRevoking(x)} aria-label={`${t('admin.revoke')}: ${x.name}`}>
                  {t('admin.revoke')}
                </Button>
              ) : null,
          },
        ]}
      />
      <FormDialog
        open={adding}
        title={t('admin.scimNew')}
        submitLabel={t('admin.scimCreate')}
        busy={create.isPending}
        error={create.formError}
        onClose={() => setAdding(false)}
        onSubmit={() => v.name.trim().length >= 2 && v.defaultOrgUnitId && create.mutate(undefined)}
      >
        <TextField label={t('admin.scimName')} hint={t('admin.scimNameHint')} required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={create.fieldErrors.name} />
        <SelectField label={t('admin.scimOrg')} hint={t('admin.scimOrgHint')} required placeholder={t('field.choose')} options={orgOptions(org.data)} value={v.defaultOrgUnitId} onChange={(e) => setV({ ...v, defaultOrgUnitId: e.target.value })} />
        <div className="form-row">
          <SelectField
            label={t('admin.scimSubject')}
            options={[
              { value: 'userName', label: 'userName' },
              { value: 'externalId', label: 'externalId' },
            ]}
            value={v.subjectFrom}
            onChange={(e) => setV({ ...v, subjectFrom: e.target.value })}
          />
          <TextField label={t('admin.scimDays')} inputMode="numeric" value={v.expiresInDays} onChange={(e) => setV({ ...v, expiresInDays: e.target.value })} error={create.fieldErrors.expiresInDays} />
        </div>
        <CheckboxField label={t('admin.scimRoles')} checked={v.manageRoles} onChange={(e) => setV({ ...v, manageRoles: e.target.checked })} />
      </FormDialog>
      <FormDialog
        open={!!revoking}
        danger
        title={t('admin.revokeTitle', { name: revoking?.name ?? '' })}
        description={t('admin.scimRevokeIntro')}
        submitLabel={t('admin.revoke')}
        busy={revoke.isPending}
        error={revoke.formError}
        onClose={() => setRevoking(null)}
        onSubmit={() => revoking && revoke.mutate(revoking.id)}
      >
        <span />
      </FormDialog>
    </Section>
  );
}

/** Single sign-on, MFA and SCIM provisioning (UAD-05, UAD-06). */
export function SignInSettingsPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  return (
    <>
      <PageHeader title={t('admin.s.signin')} intro={t('admin.signinIntro')} />
      {p.can('TENANT', 'SECURITY') && <Saml />}
      {p.can('TENANT', 'SECURITY') && <Mfa />}
      {p.can('IAM_USER', 'PROVISION') && <Scim />}
    </>
  );
}
