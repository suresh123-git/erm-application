import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { keys, useAssignments, useCatalog, useRoles } from '../../api/admin-queries';
import type { Role } from '../../api/models';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { TextField } from '../../ui/Field';
import { FormDialog, PageHeader } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { pretty } from '../work/WorkPage';

export function RolesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const roles = useRoles();
  const assignments = useAssignments();
  const [adding, setAdding] = useState(false);
  const [v, setV] = useState({ code: '', name: '' });
  const holders = (id: string) => new Set((assignments.data ?? []).filter((a) => a.roleId === id).map((a) => a.userId)).size;
  const create = useApiMutation({
    fn: async () => data<Role>(await api.POST('/v1/roles', { body: { code: v.code.trim().toUpperCase(), name: v.name.trim(), permissions: [] } })),
    invalidate: [keys.roles],
    success: t('admin.roleCreated'),
    onDone: (r) => navigate(`/admin/roles/${r.id}`),
  });
  return (
    <>
      <PageHeader
        title={t('admin.s.roles')}
        intro={t('admin.rolesIntro')}
        actions={
          <Can object="IAM_ROLE" activity="CREATE">
            <Button variant="primary" onClick={() => setAdding(true)}>
              {t('admin.newRole')}
            </Button>
          </Can>
        }
      />
      {roles.isError ? (
        <ErrorState error={roles.error} onRetry={() => void roles.refetch()} />
      ) : (
        <DataTable
          caption={t('admin.s.roles')}
          loading={roles.isPending}
          rows={roles.data ?? []}
          rowKey={(r) => r.id}
          initialSort={{ key: 'name', dir: 'asc' }}
          columns={[
            {
              key: 'name',
              header: t('admin.role'),
              width: '45%',
              sortValue: (r) => r.name,
              render: (r) => (
                <>
                  <Link to={`/admin/roles/${r.id}`}>{r.name}</Link>
                  <span className="t__sub num">{r.code}</span>
                </>
              ),
            },
            { key: 'kind', header: t('admin.roleKind'), sortValue: (r) => Number(r.isSystem), render: (r) => (r.isSystem ? <SeverityChip status band={null} label={t('admin.systemRole')} /> : t('admin.customRole')) },
            { key: 'perms', header: t('admin.permissions'), align: 'end', sortValue: (r) => r.permissions.length, render: (r) => r.permissions.length },
            { key: 'people', header: t('admin.holders'), align: 'end', sortValue: (r) => holders(r.id), render: (r) => holders(r.id) },
          ]}
        />
      )}
      <FormDialog
        open={adding}
        title={t('admin.newRole')}
        description={t('admin.newRoleIntro')}
        submitLabel={t('admin.createRole')}
        busy={create.isPending}
        error={create.formError}
        onClose={() => setAdding(false)}
        onSubmit={() => v.code && v.name && create.mutate(undefined)}
      >
        <TextField label={t('admin.roleName')} required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={create.fieldErrors.name} />
        <TextField
          label={t('admin.roleCode')}
          hint={t('admin.roleCodeHint')}
          required
          pattern="[A-Z][A-Z0-9_]{1,39}"
          value={v.code}
          onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })}
          error={create.fieldErrors.code}
        />
      </FormDialog>
    </>
  );
}

/** One role's permissions, grouped by object. System roles are shown read-only. */
export function RoleDetailPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const perms = usePermissions();
  const roles = useRoles();
  const catalog = useCatalog();
  const role = roles.data?.find((r) => r.id === id);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    if (role) setPicked(new Set(role.permissions.map((p) => `${p.object}/${p.activity}`)));
  }, [role]);

  const groups = useMemo(() => {
    const m = new Map<string, { activity: string; description: string }[]>();
    for (const c of catalog.data ?? []) m.set(c.object, [...(m.get(c.object) ?? []), c]);
    const needle = filter.trim().toLowerCase();
    return [...m.entries()].filter(([o, acts]) => !needle || o.toLowerCase().includes(needle) || acts.some((a) => a.description.toLowerCase().includes(needle)));
  }, [catalog.data, filter]);

  const save = useApiMutation({
    fn: async () =>
      data(
        await api.PATCH('/v1/roles/{id}', {
          params: { path: { id } },
          headers: ifMatch(role!.version),
          body: { permissions: [...picked].map((k) => ({ object: k.split('/')[0]!, activity: k.split('/')[1]! })) },
        }),
      ),
    invalidate: [keys.roles, ['me', 'permissions']],
    success: t('admin.roleSaved'),
  });
  const del = useApiMutation({
    fn: async () => data(await api.DELETE('/v1/roles/{id}', { params: { path: { id } } })),
    invalidate: [keys.roles],
    success: t('admin.roleDeleted'),
    onDone: () => navigate('/admin/roles'),
  });

  if (roles.isPending || catalog.isPending) return <Loading />;
  if (roles.isError) return <ErrorState error={roles.error} />;
  if (!role) return <Empty title={t('error.notFoundTitle')} body={t('error.notFoundBody')} />;
  const editable = !role.isSystem && perms.can('IAM_ROLE', 'CHANGE');
  const changed = role.permissions.length !== picked.size || role.permissions.some((p) => !picked.has(`${p.object}/${p.activity}`));

  return (
    <>
      <PageHeader
        back={<Link to="/admin/roles">{t('admin.s.roles')}</Link>}
        title={role.name}
        intro={role.isSystem ? t('admin.systemRoleIntro') : t('admin.customRoleIntro')}
        actions={
          editable && (
            <>
              {perms.can('IAM_ROLE', 'DELETE') && (
                <Button variant="danger" onClick={() => setDeleting(true)}>
                  {t('admin.deleteRole')}
                </Button>
              )}
              <Button variant="primary" disabled={!changed} busy={save.isPending} onClick={() => save.mutate(undefined)}>
                {t('admin.savePermissions', { count: picked.size })}
              </Button>
            </>
          )
        }
      />
      {save.formError && (
        <p className="form-error" role="alert" style={{ marginBottom: 16 }}>
          {save.formError}
        </p>
      )}
      <div style={{ maxWidth: 360, marginBottom: 24 }}>
        <TextField filter label={t('admin.filterPermissions')} type="search" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div style={{ display: 'grid', gap: 12 }}>
        {groups.map(([object, acts]) => (
          <fieldset key={object} className="panel" style={{ margin: 0 }}>
            <legend className="field__label" style={{ padding: '0 6px' }}>
              {t(`objects.${object}`, { defaultValue: pretty(object) })} <span className="muted num">{object}</span>
            </legend>
            <div className="checks">
              {acts.map((a) => {
                const k = `${object}/${a.activity}`;
                return (
                  <label key={k} className="check">
                    <input
                      type="checkbox"
                      checked={picked.has(k)}
                      disabled={!editable}
                      onChange={(e) =>
                        setPicked((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.add(k);
                          else n.delete(k);
                          return n;
                        })
                      }
                    />
                    {a.description}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>
      <FormDialog
        open={deleting}
        danger
        title={t('admin.deleteRoleTitle', { role: role.name })}
        description={t('admin.deleteRoleIntro')}
        submitLabel={t('admin.deleteRole')}
        busy={del.isPending}
        error={del.formError}
        onClose={() => setDeleting(false)}
        onSubmit={() => del.mutate(undefined)}
      >
        <span />
      </FormDialog>
    </>
  );
}
