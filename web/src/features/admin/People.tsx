import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { byId, keys, useOrgTree, useUsers } from '../../api/admin-queries';
import type { OrgUnitRow, User } from '../../api/models';
import { useApiMutation } from '../../lib/mutate';
import { Can } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { SelectField, TextField } from '../../ui/Field';
import { FormDialog, PageHeader } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState } from '../../ui/States';

/** Org units as options, indented by depth so the tree shows in a plain select. */
export function orgOptions(units: OrgUnitRow[] | undefined, includeClosed = false) {
  const depth = (u: OrgUnitRow) => u.path.split('/').filter(Boolean).length - 1;
  return (units ?? [])
    .filter((u) => includeClosed || !u.validTo || u.validTo >= new Date().toISOString().slice(0, 10))
    .map((u) => ({ value: u.id, label: `${'\u2003'.repeat(depth(u))}${u.name}` }));
}

export function StatusChip({ status }: { status: string }) {
  const { t } = useTranslation();
  return status === 'active' ? <SeverityChip status band="LOW" label={t('admin.active')} /> : <SeverityChip status band={null} label={t(`admin.status.${status}`, { defaultValue: status })} />;
}

function NewUserDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const org = useOrgTree();
  const [v, setV] = useState({ name: '', email: '', idpSubject: '', orgUnitId: '' });
  const [tried, setTried] = useState(false);
  const m = useApiMutation({
    fn: async () => data<User>(await api.POST('/v1/users', { body: { ...v, idpSubject: v.idpSubject.trim() || v.email.trim() } })),
    invalidate: [keys.users],
    success: t('admin.userAdded'),
    onDone: (u) => navigate(`/admin/people/${u.id}`),
  });
  const err = (k: keyof typeof v) => (tried && !v[k] && k !== 'idpSubject' ? t('field.required', { label: t(`admin.user.${k}`).toLowerCase() }) : m.fieldErrors[k]);
  return (
    <FormDialog
      open
      title={t('admin.addUser')}
      description={t('admin.addUserIntro')}
      submitLabel={t('admin.addUser')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (v.name && v.email && v.orgUnitId) m.mutate(undefined);
      }}
    >
      <TextField label={t('admin.user.name')} required autoComplete="off" value={v.name} error={err('name')} onChange={(e) => setV({ ...v, name: e.target.value })} />
      <TextField label={t('admin.user.email')} type="email" required autoComplete="off" value={v.email} error={err('email')} onChange={(e) => setV({ ...v, email: e.target.value })} />
      <TextField
        label={t('admin.user.idpSubject')}
        hint={t('admin.user.idpSubjectHint')}
        autoComplete="off"
        value={v.idpSubject}
        error={m.fieldErrors.idpSubject}
        onChange={(e) => setV({ ...v, idpSubject: e.target.value })}
      />
      <SelectField label={t('admin.user.orgUnitId')} required placeholder={t('field.choose')} options={orgOptions(org.data)} value={v.orgUnitId} error={err('orgUnitId')} onChange={(e) => setV({ ...v, orgUnitId: e.target.value })} />
    </FormDialog>
  );
}

export function PeoplePage() {
  const { t } = useTranslation();
  const users = useUsers();
  const org = useOrgTree();
  const units = byId(org.data);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const [adding, setAdding] = useState(false);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (users.data ?? []).filter((u) => (!status || u.status === status) && (!needle || u.name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle)));
  }, [users.data, q, status]);

  return (
    <>
      <PageHeader
        title={t('admin.s.people')}
        intro={t('admin.peopleIntro')}
        actions={
          <Can object="IAM_USER" activity="CREATE">
            <Button variant="primary" onClick={() => setAdding(true)}>
              {t('admin.addUser')}
            </Button>
          </Can>
        }
      />
      <div className="form-row" style={{ marginBottom: 16, maxWidth: 640 }}>
        <TextField filter label={t('admin.filterPeople')} type="search" value={q} onChange={(e) => setQ(e.target.value)} />
        <SelectField
          filter label={t('admin.statusFilter')}
          options={[
            { value: 'active', label: t('admin.active') },
            { value: 'inactive', label: t('admin.status.inactive') },
            { value: '', label: t('admin.everyone') },
          ]}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        />
      </div>
      {users.isError ? (
        <ErrorState error={users.error} onRetry={() => void users.refetch()} />
      ) : (
        <DataTable
          caption={t('admin.s.people')}
          loading={users.isPending}
          rows={rows}
          rowKey={(u) => u.id}
          initialSort={{ key: 'name', dir: 'asc' }}
          empty={<Empty title={t('admin.noPeople')} body={t('admin.noPeopleBody')} />}
          columns={[
            {
              key: 'name',
              header: t('admin.user.name'),
              width: '38%',
              sortValue: (u) => u.name,
              render: (u) => (
                <>
                  <Link to={`/admin/people/${u.id}`}>{u.name}</Link>
                  <span className="t__sub">{u.email}</span>
                </>
              ),
            },
            { key: 'org', header: t('admin.user.orgUnitId'), sortValue: (u) => units.get(u.orgUnitId)?.name, render: (u) => units.get(u.orgUnitId)?.name ?? '—' },
            { key: 'status', header: t('admin.statusFilter'), sortValue: (u) => u.status, render: (u) => <StatusChip status={u.status} /> },
          ]}
        />
      )}
      {adding && <NewUserDialog onClose={() => setAdding(false)} />}
    </>
  );
}
