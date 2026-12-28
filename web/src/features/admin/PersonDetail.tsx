import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { byId, keys, useAssignments, useOrgTree, useRoles, useUser, useUserWork } from '../../api/admin-queries';
import type { HandoverResult, RoleAssignment, User } from '../../api/models';
import { ApiProblem } from '../../api/problem';
import { PersonPicker, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { CheckboxField, SelectField, TextField } from '../../ui/Field';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Tabs } from '../../ui/Tabs';
import { pretty } from '../work/WorkPage';
import { orgOptions, StatusChip } from './People';
import { RecordHistory } from './RecordHistory';

const WORK_TYPES = ['RISK', 'CONTROL', 'ACTION_PLAN', 'ISSUE', 'INDICATOR', 'OBJECTIVE', 'INCIDENT', 'CONTROL_TEST', 'RISK_ASSESSMENT', 'EVIDENCE_REQUEST'] as const;

function EditUser({ user, onClose }: { user: User; onClose: () => void }) {
  const { t } = useTranslation();
  const org = useOrgTree();
  const [v, setV] = useState({ name: user.name, orgUnitId: user.orgUnitId, status: user.status as 'active' | 'inactive' });
  const m = useApiMutation({
    fn: async () => data<User>(await api.PATCH('/v1/users/{id}', { params: { path: { id: user.id } }, headers: ifMatch(user.version), body: v })),
    invalidate: [keys.users, keys.user(user.id), ['audit', 'history', 'USER', user.id]],
    success: t('admin.userSaved'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('admin.editUser')} submitLabel={t('action.save')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => m.mutate(undefined)}>
      <TextField label={t('admin.user.name')} required value={v.name} error={m.fieldErrors.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      <SelectField label={t('admin.user.orgUnitId')} required options={orgOptions(org.data)} value={v.orgUnitId} onChange={(e) => setV({ ...v, orgUnitId: e.target.value })} />
      <SelectField
        label={t('admin.statusFilter')}
        hint={t('admin.statusHint')}
        required
        options={[
          { value: 'active', label: t('admin.active') },
          { value: 'inactive', label: t('admin.status.inactive') },
        ]}
        value={v.status}
        onChange={(e) => setV({ ...v, status: e.target.value as 'active' | 'inactive' })}
      />
    </FormDialog>
  );
}

function AddAssignment({ userId, onClose }: { userId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const roles = useRoles();
  const org = useOrgTree();
  const root = org.data?.find((u) => !u.parentId)?.id ?? '';
  const [v, setV] = useState({ roleId: '', scopeOrgId: '', includeChildren: true, validFrom: '', validTo: '' });
  useEffect(() => {
    if (root && !v.scopeOrgId) setV((x) => ({ ...x, scopeOrgId: root }));
  }, [root]); // eslint-disable-line react-hooks/exhaustive-deps
  const [tried, setTried] = useState(false);
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/role-assignments', {
          body: { userId, roleId: v.roleId, scopeOrgId: v.scopeOrgId, includeChildren: v.includeChildren, validFrom: v.validFrom || undefined, validTo: v.validTo || undefined } as never,
        }),
      ),
    invalidate: [keys.assignments],
    success: t('admin.roleGiven'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('admin.giveRole')}
      description={t('admin.giveRoleIntro')}
      submitLabel={t('admin.giveRole')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (v.roleId && v.scopeOrgId) m.mutate(undefined);
      }}
    >
      <SelectField
        label={t('admin.role')}
        required
        placeholder={t('field.choose')}
        options={(roles.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
        value={v.roleId}
        error={tried && !v.roleId ? t('admin.pickRole') : m.fieldErrors.roleId}
        onChange={(e) => setV({ ...v, roleId: e.target.value })}
      />
      <SelectField label={t('admin.scope')} hint={t('admin.scopeHint')} required options={orgOptions(org.data)} value={v.scopeOrgId} onChange={(e) => setV({ ...v, scopeOrgId: e.target.value })} />
      <CheckboxField label={t('admin.includeChildren')} checked={v.includeChildren} onChange={(e) => setV({ ...v, includeChildren: e.target.checked })} />
      <div className="form-row">
        <TextField label={t('admin.validFrom')} type="date" value={v.validFrom} onChange={(e) => setV({ ...v, validFrom: e.target.value })} hint={t('admin.validFromHint')} />
        <TextField label={t('admin.validTo')} type="date" value={v.validTo} min={v.validFrom || undefined} onChange={(e) => setV({ ...v, validTo: e.target.value })} hint={t('admin.validToHint')} />
      </div>
    </FormDialog>
  );
}

function Assignments({ user }: { user: User }) {
  const { t } = useTranslation();
  const f = useFormat();
  const all = useAssignments();
  const roles = byId(useRoles().data);
  const units = byId(useOrgTree().data);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<RoleAssignment | null>(null);
  const remove = useApiMutation({
    fn: async (id: string) => data(await api.DELETE('/v1/role-assignments/{id}', { params: { path: { id } } })),
    invalidate: [keys.assignments],
    success: t('admin.roleRemoved'),
    onDone: () => setRemoving(null),
  });
  const rows = (all.data ?? []).filter((a) => a.userId === user.id);
  return (
    <Section
      title={t('admin.roles')}
      actions={
        <Can object="IAM_ASSIGNMENT" activity="CREATE">
          <Button onClick={() => setAdding(true)}>{t('admin.giveRole')}</Button>
        </Can>
      }
    >
      <DataTable
        caption={t('admin.roles')}
        loading={all.isPending}
        rows={rows}
        rowKey={(a) => a.id}
        empty={<Empty title={t('admin.noRoles')} body={t('admin.noRolesBody')} />}
        columns={[
          { key: 'role', header: t('admin.role'), render: (a) => roles.get(a.roleId)?.name ?? a.roleCode },
          { key: 'scope', header: t('admin.scope'), render: (a) => `${units.get(a.scopeOrgId)?.name ?? '—'}${a.includeChildren ? t('admin.andBelow') : ''}` },
          { key: 'valid', header: t('admin.valid'), render: (a) => <span className="num">{a.validTo ? `${f.shortDate(a.validFrom)} – ${f.shortDate(a.validTo)}` : t('admin.fromOn', { date: f.shortDate(a.validFrom) })}</span> },
          {
            key: 'act',
            header: t('home.action'),
            hideHeader: true,
            align: 'end',
            render: (a) => (
              <Can object="IAM_ASSIGNMENT" activity="DELETE">
                <Button size="small" variant="quiet" onClick={() => setRemoving(a)} aria-label={`${t('admin.removeRole')}: ${roles.get(a.roleId)?.name ?? a.roleCode}`}>
                  {t('admin.removeRole')}
                </Button>
              </Can>
            ),
          },
        ]}
      />
      {adding && <AddAssignment userId={user.id} onClose={() => setAdding(false)} />}
      {removing && (
        <FormDialog
          open
          danger
          title={t('admin.removeRoleTitle', { role: roles.get(removing.roleId)?.name ?? removing.roleCode })}
          description={t('admin.removeRoleIntro', { name: user.name })}
          submitLabel={t('admin.removeRole')}
          busy={remove.isPending}
          error={remove.formError}
          onClose={() => setRemoving(null)}
          onSubmit={() => remove.mutate(removing.id)}
        >
          <span />
        </FormDialog>
      )}
    </Section>
  );
}

function Handover({ user, onClose }: { user: User; onClose: () => void }) {
  const { t } = useTranslation();
  const work = useUserWork(user.id);
  const held = WORK_TYPES.filter((k) => (work.data?.counts[k] ?? 0) > 0);
  const [to, setTo] = useState<Person | null>(null);
  const [types, setTypes] = useState<string[]>([]);
  const [preview, setPreview] = useState<HandoverResult | null>(null);
  const [tried, setTried] = useState(false);
  useEffect(() => setTypes(held), [held.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = useApiMutation({
    fn: async (dryRun: boolean) =>
      data<HandoverResult>(await api.POST('/v1/users/{id}/handover', { params: { path: { id: user.id } }, body: { toUserId: to!.id, types: types as never, dryRun } })),
    invalidate: [keys.userWork(user.id), keys.orphaned],
    success: (r) => (r.dryRun ? '' : t('admin.handedOver', { count: r.moved, name: r.to.name })),
    onDone: (r) => (r.dryRun ? setPreview(r) : onClose()),
  });
  const skipped = preview ? (Array.isArray(preview.skipped) ? preview.skipped.length : preview.skipped) : 0;
  return (
    <FormDialog
      open
      title={t('admin.handoverTitle', { name: user.name })}
      description={t('admin.handoverIntro')}
      submitLabel={preview ? t('admin.handoverConfirm', { count: preview.moved }) : t('admin.handoverCheck')}
      busy={run.isPending}
      error={run.formError}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (!to || !types.length) return;
        run.mutate(!preview);
      }}
    >
      {work.isPending ? (
        <Loading />
      ) : (
        <>
          <PersonPicker label={t('admin.handoverTo')} required value={to} exclude={[user.id]} onChange={(p) => { setTo(p); setPreview(null); }} error={tried && !to ? t('admin.pickPerson') : run.fieldErrors.toUserId} />
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field__label">{t('admin.handoverWhat')}</legend>
            <div className="checks">
              {held.map((k) => (
                <CheckboxField
                  key={k}
                  label={`${t(`objects.${k}`, { defaultValue: pretty(k) })} (${work.data!.counts[k]})`}
                  checked={types.includes(k)}
                  onChange={(e) => {
                    setPreview(null);
                    setTypes((x) => (e.target.checked ? [...x, k] : x.filter((y) => y !== k)));
                  }}
                />
              ))}
            </div>
          </fieldset>
          {preview && (
            <p role="status" className="panel" style={{ padding: 16 }}>
              {t('admin.handoverPreview', { count: preview.moved, name: preview.to.name })} {skipped > 0 && t('admin.handoverSkipped', { count: skipped })}
            </p>
          )}
        </>
      )}
    </FormDialog>
  );
}

function Erase({ user, onClose }: { user: User; onClose: () => void }) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState('');
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/users/{id}/erase', { params: { path: { id: user.id } } })),
    invalidate: [keys.users, keys.user(user.id)],
    success: t('admin.erased'),
    onDone: onClose,
  });
  const openWork = m.problem?.code === 'open_work';
  return (
    <FormDialog
      open
      danger
      title={t('admin.eraseTitle', { name: user.name })}
      description={t('admin.eraseIntro')}
      submitLabel={t('admin.erase')}
      busy={m.isPending}
      error={openWork ? t('admin.eraseOpenWork', { detail: m.problem!.detail }) : m.formError}
      onClose={onClose}
      onSubmit={() => typed.trim() === user.name && m.mutate(undefined)}
    >
      <TextField
        label={t('admin.eraseType', { name: user.name })}
        required
        autoComplete="off"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        error={typed && typed.trim() !== user.name ? t('admin.eraseMismatch') : undefined}
      />
    </FormDialog>
  );
}

function Work({ user }: { user: User }) {
  const { t } = useTranslation();
  const work = useUserWork(user.id);
  const [handing, setHanding] = useState(false);
  if (work.isPending) return <Loading />;
  if (work.isError) return <ErrorState error={work.error} onRetry={() => void work.refetch()} />;
  return (
    <Section
      title={t('admin.workHeld', { count: work.data.total })}
      actions={
        work.data.total > 0 && (
          <Can object="IAM_USER" activity="HANDOVER">
            <Button onClick={() => setHanding(true)}>{t('admin.handover')}</Button>
          </Can>
        )
      }
    >
      <DataTable
        caption={t('admin.workHeld', { count: work.data.total })}
        rows={work.data.items}
        rowKey={(i) => `${i.type}:${i.id}`}
        empty={<Empty title={t('admin.noWork')} body={t('admin.noWorkBody')} />}
        columns={[
          { key: 'type', header: t('work.kind'), sortValue: (i) => i.type, render: (i) => t(`objects.${i.type}`, { defaultValue: pretty(i.type) }) },
          { key: 'no', header: t('work.number'), render: (i) => <span className="num">{i.no}</span> },
          { key: 'title', header: t('work.title'), width: '55%', render: (i) => i.title },
        ]}
      />
      {handing && <Handover user={user} onClose={() => setHanding(false)} />}
    </Section>
  );
}

export function PersonDetailPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const user = useUser(id);
  const units = byId(useOrgTree().data);
  const perms = usePermissions();
  const [editing, setEditing] = useState(false);
  const [erasing, setErasing] = useState(false);
  if (user.isPending) return <Loading />;
  if (user.isError) return user.error instanceof ApiProblem && user.error.status === 404 ? <Empty title={t('error.notFoundTitle')} body={t('error.notFoundBody')} /> : <ErrorState error={user.error} />;
  const u = user.data;
  return (
    <>
      <PageHeader
        back={<Link to="/admin/people">{t('admin.s.people')}</Link>}
        title={u.name}
        intro={u.email}
        actions={
          <>
            <Can object="IAM_USER" activity="CHANGE">
              <Button onClick={() => setEditing(true)}>{t('admin.editUser')}</Button>
            </Can>
            {u.status === 'inactive' && perms.can('IAM_USER', 'ERASE') && (
              <Button variant="danger" onClick={() => setErasing(true)}>
                {t('admin.erase')}
              </Button>
            )}
          </>
        }
      />
      <div className="panel" style={{ marginBottom: 32 }}>
        <Facts
          items={[
            [t('admin.statusFilter'), <StatusChip key="s" status={u.status} />],
            [t('admin.user.orgUnitId'), units.get(u.orgUnitId)?.name ?? '—'],
            [t('admin.user.idpSubject'), <span key="i" className="num">{u.idpSubject}</span>],
          ]}
        />
      </div>
      <Tabs
        label={u.name}
        tabs={[
          { id: 'roles', label: t('admin.roles'), content: <Assignments user={u} /> },
          { id: 'work', label: t('admin.work'), content: <Work user={u} /> },
          ...(perms.can('AUDIT_LOG', 'DISPLAY') ? [{ id: 'history', label: t('history.title'), content: <RecordHistory objectType="USER" id={u.id} /> }] : []),
        ]}
      />
      {editing && <EditUser user={u} onClose={() => setEditing(false)} />}
      {erasing && <Erase user={u} onClose={() => setErasing(false)} />}
    </>
  );
}
