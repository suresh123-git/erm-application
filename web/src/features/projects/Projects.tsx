import { useState, type ReactNode } from 'react';
import { Link, Outlet, useNavigate, useParams } from 'react-router';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { byId, useCategories, useOrgTree } from '../../api/admin-queries';
import { api, data, ifMatch } from '../../api/client';
import { fk, useEscalation, useEscalations, usePrograms, useProgram, useProgramSummary, useProject, useProjectRisk, useProjects } from '../../api/f10-queries';
import type { Escalation, EscalationStatus, Program, Project, ProjectPhase, ProjectRisk, ProjectRiskDetail, ProjectRow, ProjectStatus } from '../../api/models';
import { useMe } from '../../api/queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { RiskSearch, type PickedRisk } from '../../forms/RiskSearch';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import type { Severity } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Terrain, type TerrainPoint } from '../../ui/Terrain';
import { orgOptions } from '../admin/People';

const PHASES: ProjectPhase[] = ['initiation', 'planning', 'execution', 'closure'];
const RESPONSES = ['avoid', 'reduce', 'transfer', 'accept'] as const;
const LEVELS = [1, 2, 3, 4, 5];

/** Severity of a project risk score on the 5 × 5 matrix; at or above the escalation threshold it is critical. */
export function scoreLevel(score: number, threshold = 15): Severity {
  if (score >= threshold) return 'critical';
  if (score >= 10) return 'high';
  if (score >= 5) return 'medium';
  return 'low';
}

export function ScoreChip({ score, threshold }: { score: number; threshold?: number }) {
  const { t } = useTranslation();
  const s = scoreLevel(score, threshold);
  return (
    <span className={`chip chip--${s}`}>
      <span className="chip__dot" aria-hidden="true" />
      {t(`severity.${s}`)}
      <span className="num"> {score}</span>
    </span>
  );
}

const editsProject = (meId: string | undefined, p: { managerId: string; members?: { userId: string }[] }, canChange: boolean) =>
  canChange || p.managerId === meId || !!p.members?.some((m) => m.userId === meId);

export function ProjectsLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  return (
    <div className="area">
      <SubNav
        label={t('pj.nav.label')}
        items={[
          { to: '/projects', label: t('pj.nav.projects'), end: true },
          { to: '/projects/programs', label: t('pj.nav.programs') },
          ...(p.can('PROJECT', 'ESCALATE') || p.can('PROJECT', 'DISPLAY') ? [{ to: '/projects/escalations', label: t('pj.nav.escalations') }] : []),
        ]}
      />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

function ProjectTable({ rows, programs }: { rows: ProjectRow[]; programs?: Map<string, { name: string }> }) {
  const { t } = useTranslation();
  const names = usePeopleNames(rows.map((r) => r.managerId));
  return (
    <div className="table-wrap">
      <table className="t">
        <caption className="visually-hidden">{t('pj.nav.projects')}</caption>
        <thead>
          <tr>
            <th scope="col" style={{ width: '40%' }}>
              {t('pj.project')}
            </th>
            <th scope="col">{t('pj.phase')}</th>
            <th scope="col">{t('pj.manager')}</th>
            <th scope="col">{t('pj.openRisks')}</th>
            <th scope="col">{t('pj.highest')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <Link to={`/projects/${r.id}`} style={{ fontWeight: 600 }}>
                  {r.name}
                </Link>
                <span className="t__sub">
                  <span className="num">{r.projectNo}</span>
                  {r.programId && programs?.get(r.programId) && ` · ${programs.get(r.programId)!.name}`}
                  {r.status !== 'active' && ` · ${t(`pj.statusOf.${r.status}`)}`}
                </span>
              </td>
              <td>{t(`pj.phaseOf.${r.phase}`)}</td>
              <td>{names(r.managerId)}</td>
              <td className="num">{r.openRisks ?? 0}</td>
              <td>
                {r.maxScore ? (
                  <ScoreChip score={r.maxScore} threshold={r.escalationScore ?? undefined} />
                ) : r.openRisks ? (
                  <span className="muted">—</span>
                ) : (
                  <span className="muted">{t('pj.noRisks')}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** UPJ-01: projects the user can see, with their open risks and the highest score in each. */
export function ProjectsPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  const [status, setStatus] = useState<ProjectStatus | ''>('active');
  const list = useProjects(status ? { status } : {});
  const programs = usePrograms();
  const [dialog, setDialog] = useState<'' | 'project' | 'program'>('');
  const canCreate = p.can('PROJECT', 'CHANGE');
  return (
    <>
      <PageHeader
        title={t('pj.title')}
        intro={t('pj.intro')}
        actions={
          canCreate && (
            <>
              <Button variant="primary" onClick={() => setDialog('project')}>
                {t('pj.newProject')}
              </Button>
              <Button onClick={() => setDialog('program')}>{t('pj.newProgram')}</Button>
            </>
          )
        }
      />
      <div className="panel filters">
        <div className="filters__row">
          <div className="pills" role="group" aria-label={t('pj.status')}>
            {(['active', 'on_hold', 'closed', ''] as const).map((s) => (
              <button key={s || 'all'} type="button" className="pill" aria-pressed={status === s} onClick={() => setStatus(s)}>
                {s ? t(`pj.statusOf.${s}`) : t('pj.all')}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="panel">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={t('pj.none')} body={canCreate ? t('pj.noneBody') : t('pj.noneMember')} />
        ) : (
          <ProjectTable rows={list.data} programs={byId(programs.data)} />
        )}
      </div>
      {dialog === 'project' && <ProjectDialog onClose={() => setDialog('')} />}
      {dialog === 'program' && <ProgramDialog onClose={() => setDialog('')} />}
    </>
  );
}

/** My work: the projects the person manages or belongs to. */
export function MyProjects() {
  const { t } = useTranslation();
  const list = useProjects({ status: 'active' });
  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  if (list.data.length === 0) return <Empty title={t('pj.noneMine')} body={t('pj.noneMineBody')} />;
  return <ProjectTable rows={list.data} />;
}

function ProgramDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const units = useOrgTree();
  const me = useMe();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [unit, setUnit] = useState('');
  const [manager, setManager] = useState<Person | null>(null);
  const [shown, setShown] = useState(false);
  const managerId = manager?.id ?? me.data?.user.id;
  const ok = name.trim().length >= 3 && !!unit && !!managerId;
  const m = useApiMutation({
    fn: async () =>
      data<{ id: string }>(
        await api.POST('/v1/programs', { body: { name: name.trim(), orgUnitId: unit, managerId: managerId!, ...(description.trim() ? { description: description.trim() } : {}) } as never }),
      ),
    invalidate: [fk.programs],
    success: t('pj.programCreated'),
    onDone: (r) => navigate(`/projects/programs/${r.id}`),
  });
  return (
    <FormDialog
      open
      title={t('pj.newProgram')}
      description={t('pj.programIntro')}
      submitLabel={t('pj.createProgram')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (ok) m.mutate(undefined);
      }}
    >
      <TextField label={t('pj.name')} required value={name} onChange={(e) => setName(e.target.value)} error={shown && name.trim().length < 3 ? t('pj.err.name') : m.fieldErrors.name} />
      <TextAreaField label={t('pj.description')} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      <SelectField
        label={t('pj.unit')}
        required
        placeholder={t('pj.choose')}
        options={orgOptions(units.data)}
        value={unit}
        onChange={(e) => setUnit(e.target.value)}
        error={shown && !unit ? t('pj.err.unit') : undefined}
      />
      <PersonPicker label={t('pj.manager')} value={manager} onChange={setManager} hint={t('pj.managerHint')} />
    </FormDialog>
  );
}

function ProjectDialog({ onClose, project, programId }: { onClose: () => void; project?: Project; programId?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const units = useOrgTree();
  const programs = usePrograms();
  const me = useMe();
  const [name, setName] = useState(project?.name ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const [program, setProgram] = useState(project?.programId ?? programId ?? '');
  const [unit, setUnit] = useState(project?.orgUnitId ?? '');
  const [phase, setPhase] = useState<ProjectPhase>(project?.phase ?? 'initiation');
  const [start, setStart] = useState(project?.startDate ?? '');
  const [end, setEnd] = useState(project?.endDate ?? '');
  const [budget, setBudget] = useState(project?.budget != null ? String(project.budget) : '');
  const [threshold, setThreshold] = useState(project?.escalationScore != null ? String(project.escalationScore) : '');
  const [manager, setManager] = useState<Person | null>(null);
  const [shown, setShown] = useState(false);
  const managerId = manager?.id ?? project?.managerId ?? me.data?.user.id;
  const th = threshold ? Number(threshold) : null;
  const errs = {
    name: name.trim().length < 3 ? t('pj.err.name') : undefined,
    unit: !unit ? t('pj.err.unit') : undefined,
    end: start && end && end < start ? t('pj.err.dates') : undefined,
    budget: budget && !(Number(budget) >= 0) ? t('pj.err.budget') : undefined,
    threshold: th !== null && !(Number.isInteger(th) && th >= 1 && th <= 25) ? t('pj.err.threshold') : undefined,
  };
  const ok = !Object.values(errs).some(Boolean) && !!managerId;
  const body = {
    name: name.trim(),
    orgUnitId: unit,
    managerId,
    phase,
    ...(description.trim() ? { description: description.trim() } : {}),
    ...(program ? { programId: program } : {}),
    ...(start ? { startDate: start } : {}),
    ...(end ? { endDate: end } : {}),
    ...(budget ? { budget: Number(budget) } : {}),
    ...(project ? { escalationScore: th } : th !== null ? { escalationScore: th } : {}),
  };
  const m = useApiMutation({
    fn: async () =>
      project
        ? data<Project>(await api.PATCH('/v1/projects/{id}', { params: { path: { id: project.id } }, headers: ifMatch(project.version), body: body as never }))
        : data<Project>(await api.POST('/v1/projects', { body: body as never })),
    invalidate: [fk.projects, fk.programs, ...(project ? [fk.project(project.id)] : [])],
    success: project ? t('pj.projectSaved') : t('pj.projectCreated'),
    onDone: (r) => (project ? onClose() : navigate(`/projects/${r.id}`)),
  });
  return (
    <FormDialog
      open
      title={project ? t('pj.editProject') : t('pj.newProject')}
      description={project ? undefined : t('pj.projectIntro')}
      submitLabel={project ? t('action.save') : t('pj.createProject')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (ok) m.mutate(undefined);
      }}
    >
      <TextField label={t('pj.name')} required value={name} onChange={(e) => setName(e.target.value)} error={(shown && errs.name) || m.fieldErrors.name} />
      <TextAreaField label={t('pj.description')} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      <SelectField
        label={t('pj.program')}
        placeholder={t('pj.noProgram')}
        options={(programs.data ?? []).filter((g) => g.status === 'active').map((g) => ({ value: g.id, label: g.name }))}
        value={program}
        onChange={(e) => setProgram(e.target.value)}
      />
      <SelectField
        label={t('pj.unit')}
        required
        placeholder={t('pj.choose')}
        options={orgOptions(units.data)}
        value={unit}
        onChange={(e) => setUnit(e.target.value)}
        error={shown ? errs.unit : undefined}
      />
      <SelectField label={t('pj.phase')} options={PHASES.map((x) => ({ value: x, label: t(`pj.phaseOf.${x}`) }))} value={phase} onChange={(e) => setPhase(e.target.value as ProjectPhase)} />
      <PersonPicker label={t('pj.manager')} value={manager} onChange={setManager} hint={project ? t('pj.managerKeep') : t('pj.managerHint')} />
      <div className="form-row">
        <TextField label={t('pj.start')} type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        <TextField label={t('pj.end')} type="date" value={end} onChange={(e) => setEnd(e.target.value)} error={shown ? errs.end : undefined} />
      </div>
      <div className="form-row">
        <TextField label={t('pj.budget')} inputMode="decimal" hint={t('pj.budgetHint')} value={budget} onChange={(e) => setBudget(e.target.value)} error={shown ? errs.budget : undefined} />
        <TextField
          label={t('pj.threshold')}
          inputMode="numeric"
          hint={t('pj.thresholdHint')}
          value={threshold}
          onChange={(e) => setThreshold(e.target.value)}
          error={shown ? errs.threshold : undefined}
        />
      </div>
    </FormDialog>
  );
}

export function ProgramsPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  const list = usePrograms();
  const names = usePeopleNames((list.data ?? []).map((g) => g.managerId));
  const [open, setOpen] = useState(false);
  return (
    <>
      <PageHeader
        title={t('pj.nav.programs')}
        intro={t('pj.programsIntro')}
        actions={
          p.can('PROJECT', 'CHANGE') && (
            <Button variant="primary" onClick={() => setOpen(true)}>
              {t('pj.newProgram')}
            </Button>
          )
        }
      />
      <div className="panel">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={t('pj.noPrograms')} body={t('pj.noProgramsBody')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('pj.nav.programs')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '55%' }}>
                    {t('pj.programName')}
                  </th>
                  <th scope="col">{t('pj.manager')}</th>
                  <th scope="col">{t('pj.status')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((g) => (
                  <tr key={g.id}>
                    <td>
                      <Link to={`/projects/programs/${g.id}`} style={{ fontWeight: 600 }}>
                        {g.name}
                      </Link>
                      <span className="t__sub num">{g.programNo}</span>
                    </td>
                    <td>{names(g.managerId)}</td>
                    <td>{t(`pj.statusOf.${g.status}`)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {open && <ProgramDialog onClose={() => setOpen(false)} />}
    </>
  );
}

/** UPJ-04: a program's projects and the risk categories that recur across them. */
export function ProgramPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const p = usePermissions();
  const me = useMe();
  const g = useProgram(id);
  const sum = useProgramSummary(id);
  const units = useOrgTree();
  const names = usePeopleNames(g.data ? [g.data.managerId] : []);
  const [dialog, setDialog] = useState<'' | 'project' | { ids: string[]; category: string }>('');
  if (g.isPending) return <Loading />;
  if (g.isError) return <ErrorState error={g.error} onRetry={() => void g.refetch()} />;
  const x: Program = g.data;
  const canEdit = p.can('PROJECT', 'CHANGE') || x.managerId === me.data?.user.id;
  const systemic = (sum.data?.categories ?? []).filter((c) => c.systemic);
  return (
    <>
      <PageHeader
        back={<Link to="/projects/programs">{t('pj.nav.programs')}</Link>}
        title={x.name}
        intro={
          <>
            <span className="num">{x.programNo}</span> · {t(`pj.statusOf.${x.status}`)}
          </>
        }
        actions={
          canEdit &&
          x.status === 'active' && (
            <Button variant="primary" onClick={() => setDialog('project')}>
              {t('pj.addProject')}
            </Button>
          )
        }
      />
      <Facts
        items={[
          [t('pj.manager'), names(x.managerId)],
          [t('pj.unit'), byId(units.data).get(x.orgUnitId)?.name ?? '—'],
          [t('pj.projectsCount'), String(x.projects.length)],
        ]}
      />
      {x.description && <p className="prose">{x.description}</p>}
      <Section title={t('pj.nav.projects')}>{x.projects.length === 0 ? <p className="muted">{t('pj.noProjectsYet')}</p> : <ProjectTable rows={x.projects} />}</Section>
      <Section title={t('pj.systemicTitle')}>
        {sum.isPending ? (
          <Loading lines={2} />
        ) : sum.isError ? (
          <ErrorState error={sum.error} onRetry={() => void sum.refetch()} />
        ) : sum.data.categories.length === 0 ? (
          <p className="muted">{t('pj.noOpenRisks')}</p>
        ) : (
          <>
            <p className="small muted">{t('pj.systemicRule', { score: sum.data.threshold.score, count: sum.data.threshold.projects })}</p>
            {systemic.length > 0 && <Banner>{t('pj.systemicFound', { count: systemic.length })}</Banner>}
            <div className="table-wrap">
              <table className="t">
                <caption className="visually-hidden">{t('pj.systemicTitle')}</caption>
                <thead>
                  <tr>
                    <th scope="col" style={{ width: '35%' }}>
                      {t('pj.category')}
                    </th>
                    <th scope="col">{t('pj.projectsCount')}</th>
                    <th scope="col">{t('pj.risksCount')}</th>
                    <th scope="col">{t('pj.highest')}</th>
                    <th scope="col">
                      <span className="visually-hidden">{t('pj.actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sum.data.categories.map((c) => (
                    <tr key={c.categoryId ?? 'none'}>
                      <td>
                        {c.category ?? t('pj.uncategorised')}
                        {c.systemic && (
                          <span className="t__sub">
                            <span className="chip chip--high">
                              <span className="chip__dot" aria-hidden="true" />
                              {t('pj.systemic')}
                            </span>
                          </span>
                        )}
                      </td>
                      <td className="num">{c.projects}</td>
                      <td className="num">{c.risks}</td>
                      <td>
                        <ScoreChip score={c.maxScore} />
                      </td>
                      <td>
                        {c.systemic && canEdit && (
                          <Button size="small" onClick={() => setDialog({ ids: c.riskIds, category: c.category ?? t('pj.uncategorised') })}>
                            {t('pj.escalatePattern')}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Section>
      {dialog === 'project' && <ProjectDialog programId={x.id} onClose={() => setDialog('')} />}
      {typeof dialog === 'object' && (
        <EscalateDialog
          ids={dialog.ids}
          suggested={t('pj.patternReason', { category: dialog.category, count: dialog.ids.length })}
          invalidate={[fk.programSummary(x.id)]}
          onClose={() => setDialog('')}
        />
      )}
    </>
  );
}

function riskPoints(risks: ProjectRisk[], threshold: number, t: TFunction): TerrainPoint[] {
  return risks
    .filter((r) => r.status === 'open')
    .map((r) => ({
      id: r.id,
      label: r.riskNo,
      likelihood: r.likelihood,
      impact: r.impact,
      level: scoreLevel(r.score, threshold),
      href: `/projects/risks/${r.id}`,
      note: t('pj.pointNote', { title: r.title, score: r.score }),
    }));
}

/** UPJ-01, UPJ-02: one project with its members and its risk register on the 5 × 5 matrix. */
export function ProjectPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const me = useMe();
  const q = useProject(id);
  const programs = usePrograms();
  const units = useOrgTree();
  const cats = useCategories();
  const names = usePeopleNames(q.data ? [q.data.managerId, q.data.sponsorId ?? '', ...q.data.risks.map((r) => r.ownerId)].filter(Boolean) : []);
  const [dialog, setDialog] = useState<'' | 'risk' | 'edit' | 'close' | 'members' | 'escalate'>('');
  const [picked, setPicked] = useState<string[]>([]);
  const [showClosed, setShowClosed] = useState(false);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const x = q.data;
  const canChange = p.can('PROJECT', 'CHANGE');
  const canManage = canChange || x.managerId === me.data?.user.id;
  const canEdit = editsProject(me.data?.user.id, x, canChange);
  const open = x.status !== 'closed';
  const catName = byId(cats.data);
  const program = x.programId ? byId(programs.data).get(x.programId) : undefined;
  const risks = x.risks.filter((r) => showClosed || r.status === 'open').sort((a, b) => b.score - a.score);
  const pending = x.risks.filter((r) => r.status === 'open' && r.score >= x.escalationThreshold && !r.enterpriseRiskId);
  return (
    <>
      <PageHeader
        back={<Link to="/projects">{t('pj.nav.projects')}</Link>}
        title={x.name}
        intro={
          <>
            <span className="num">{x.projectNo}</span> · {t(`pj.phaseOf.${x.phase}`)} · {t(`pj.statusOf.${x.status}`)}
          </>
        }
        actions={
          open && (
            <>
              {canEdit && (
                <Button variant="primary" onClick={() => setDialog('risk')}>
                  {t('pj.addRisk')}
                </Button>
              )}
              {canManage && <Button onClick={() => setDialog('edit')}>{t('pj.edit')}</Button>}
              {canManage && <Button onClick={() => setDialog('close')}>{t('pj.closeProject')}</Button>}
            </>
          )
        }
      />
      {x.status === 'closed' && x.closedNote && <Banner>{t('pj.closedBanner', { note: x.closedNote })}</Banner>}
      <Facts
        items={[
          [t('pj.program'), program ? <Link to={`/projects/programs/${program.id}`}>{program.name}</Link> : t('pj.noProgram')],
          [t('pj.manager'), names(x.managerId)],
          [t('pj.sponsor'), x.sponsorId ? names(x.sponsorId) : '—'],
          [t('pj.unit'), byId(units.data).get(x.orgUnitId)?.name ?? '—'],
          [t('pj.dates'), x.startDate && x.endDate ? t('pj.dateRange', { from: f.date(x.startDate), to: f.date(x.endDate) }) : '—'],
          [t('pj.budget'), x.budget != null ? f.inr(x.budget) : '—'],
          [t('pj.threshold'), t('pj.thresholdValue', { score: x.escalationThreshold })],
        ]}
      />
      {x.description && <p className="prose">{x.description}</p>}
      <div className="stats">
        <Stat value={x.risks.filter((r) => r.status === 'open').length} label={t('pj.openRisks')} />
        <Stat value={pending.length} label={t('pj.atThreshold')} tone={pending.length ? 'critical' : undefined} />
        <Stat value={x.risks.filter((r) => r.enterpriseRiskId).length} label={t('pj.linkedEnterprise')} />
      </div>
      <Section title={t('pj.matrix')}>
        {x.risks.some((r) => r.status === 'open') ? (
          <Terrain title={t('pj.matrixTitle', { name: x.name })} points={riskPoints(x.risks, x.escalationThreshold, t)} contours={[5, 10, x.escalationThreshold]} />
        ) : (
          <p className="muted">{t('pj.noOpenRisks')}</p>
        )}
      </Section>
      <Section
        title={t('pj.register')}
        actions={
          <>
            <CheckboxField label={t('pj.showClosed')} checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
            {canEdit && open && (
              <Button size="small" disabled={picked.length === 0} onClick={() => setDialog('escalate')}>
                {picked.length ? t('pj.escalateN', { count: picked.length }) : t('pj.escalate')}
              </Button>
            )}
          </>
        }
      >
        {risks.length === 0 ? (
          <Empty title={t('pj.noRisksYet')} body={canEdit && open ? t('pj.noRisksYetBody') : undefined} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('pj.register')}</caption>
              <thead>
                <tr>
                  {canEdit && open && (
                    <th scope="col" style={{ width: 40 }}>
                      <span className="visually-hidden">{t('pj.select')}</span>
                    </th>
                  )}
                  <th scope="col" style={{ width: '42%' }}>
                    {t('pj.risk')}
                  </th>
                  <th scope="col">{t('pj.owner')}</th>
                  <th scope="col">{t('pj.score')}</th>
                  <th scope="col">{t('pj.enterprise')}</th>
                </tr>
              </thead>
              <tbody>
                {risks.map((r) => (
                  <tr key={r.id}>
                    {canEdit && open && (
                      <td>
                        {r.status === 'open' && (
                          <input
                            type="checkbox"
                            aria-label={t('pj.selectRisk', { title: r.title })}
                            checked={picked.includes(r.id)}
                            onChange={(e) => setPicked(e.target.checked ? [...picked, r.id] : picked.filter((i) => i !== r.id))}
                          />
                        )}
                      </td>
                    )}
                    <td>
                      <Link to={`/projects/risks/${r.id}`} style={{ fontWeight: 600 }}>
                        {r.title}
                      </Link>
                      <span className="t__sub">
                        <span className="num">{r.riskNo}</span>
                        {r.categoryId && ` · ${catName.get(r.categoryId)?.name ?? ''}`}
                        {r.status === 'closed' && ` · ${t('pj.closed')}`}
                      </span>
                    </td>
                    <td>{names(r.ownerId)}</td>
                    <td>
                      <ScoreChip score={r.score} threshold={x.escalationThreshold} />
                      <span className="t__sub">{t('pj.lxi', { l: r.likelihood, i: r.impact })}</span>
                    </td>
                    <td>{r.enterpriseRiskId ? <Link to={`/risks/${r.enterpriseRiskId}`}>{t('pj.linked')}</Link> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section
        title={t('pj.members')}
        actions={
          canManage &&
          open && (
            <Button size="small" onClick={() => setDialog('members')}>
              {t('pj.editMembers')}
            </Button>
          )
        }
      >
        <p className="small muted">{t('pj.membersIntro')}</p>
        {x.members.length === 0 ? (
          <p className="muted">{t('pj.noMembers')}</p>
        ) : (
          <ul className="plain rows">
            {x.members.map((m) => (
              <li key={m.userId}>{m.name}</li>
            ))}
          </ul>
        )}
      </Section>
      {dialog === 'risk' && <RiskDialog project={x} onClose={() => setDialog('')} />}
      {dialog === 'edit' && <ProjectDialog project={x} onClose={() => setDialog('')} />}
      {dialog === 'close' && <CloseProjectDialog project={x} onClose={() => setDialog('')} />}
      {dialog === 'members' && <MembersDialog project={x} onClose={() => setDialog('')} />}
      {dialog === 'escalate' && (
        <EscalateDialog
          ids={picked}
          invalidate={[fk.project(x.id)]}
          onClose={(done) => {
            setDialog('');
            if (done) setPicked([]);
          }}
        />
      )}
    </>
  );
}

function MembersDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { t } = useTranslation();
  const [members, setMembers] = useState(project.members.map((m) => ({ id: m.userId, name: m.name })));
  const [adding, setAdding] = useState<Person | null>(null);
  const m = useApiMutation({
    fn: async () => data(await api.PATCH('/v1/projects/{id}', { params: { path: { id: project.id } }, headers: ifMatch(project.version), body: { memberIds: members.map((x) => x.id) } as never })),
    invalidate: [fk.project(project.id)],
    success: t('pj.membersSaved'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('pj.editMembers')}
      description={t('pj.membersIntro')}
      submitLabel={t('action.save')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => m.mutate(undefined)}
    >
      <PersonPicker
        label={t('pj.addMember')}
        value={adding}
        exclude={[project.managerId, ...members.map((x) => x.id)]}
        onChange={(v) => {
          if (v) setMembers([...members, { id: v.id, name: v.name }]);
          setAdding(null);
        }}
      />
      {members.length === 0 ? (
        <p className="muted">{t('pj.noMembers')}</p>
      ) : (
        <ul className="plain rows">
          {members.map((x) => (
            <li key={x.id}>
              <span>{x.name}</span>
              <Button size="small" variant="quiet" onClick={() => setMembers(members.filter((y) => y.id !== x.id))}>
                {t('pj.removeMember', { name: x.name })}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </FormDialog>
  );
}

function CloseProjectDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { t } = useTranslation();
  const openRisks = project.risks.filter((r) => r.status === 'open').length;
  const [note, setNote] = useState('');
  const [closeRisks, setCloseRisks] = useState(false);
  const [shown, setShown] = useState(false);
  const ok = note.trim().length >= 10 && (openRisks === 0 || closeRisks);
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.PATCH('/v1/projects/{id}', {
          params: { path: { id: project.id } },
          headers: ifMatch(project.version),
          body: { status: 'closed', closedNote: note.trim(), ...(openRisks ? { closeOpenRisks: true } : {}) } as never,
        }),
      ),
    invalidate: [fk.project(project.id), fk.projects],
    success: t('pj.projectClosed'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      danger
      title={t('pj.closeProject')}
      description={t('pj.closeIntro')}
      submitLabel={t('pj.closeProject')}
      busy={m.isPending}
      error={m.formError ?? (shown && openRisks > 0 && !closeRisks ? t('pj.err.openRisks', { count: openRisks }) : undefined)}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (ok) m.mutate(undefined);
      }}
    >
      <TextAreaField label={t('pj.closedNote')} required rows={3} value={note} onChange={(e) => setNote(e.target.value)} error={shown && note.trim().length < 10 ? t('pj.err.note') : undefined} />
      {openRisks > 0 && <CheckboxField label={t('pj.closeRisksToo', { count: openRisks })} checked={closeRisks} onChange={(e) => setCloseRisks(e.target.checked)} />}
    </FormDialog>
  );
}

function Ratings({ l, i, setL, setI }: { l: number; i: number; setL: (n: number) => void; setI: (n: number) => void }) {
  const { t } = useTranslation();
  return (
    <div className="form-row">
      <SelectField
        label={t('pj.likelihood')}
        required
        options={LEVELS.map((n) => ({ value: String(n), label: t(`pj.likelihoodOf.${n}`) }))}
        value={String(l)}
        onChange={(e) => setL(Number(e.target.value))}
      />
      <SelectField label={t('pj.impact')} required options={LEVELS.map((n) => ({ value: String(n), label: t(`pj.impactOf.${n}`) }))} value={String(i)} onChange={(e) => setI(Number(e.target.value))} />
    </div>
  );
}

function RiskDialog({ project, risk, onClose }: { project?: Project; risk?: ProjectRiskDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const toastNav = useNavigate();
  const cats = useCategories();
  const me = useMe();
  const [title, setTitle] = useState(risk?.title ?? '');
  const [cause, setCause] = useState(risk?.cause ?? '');
  const [consequence, setConsequence] = useState(risk?.consequence ?? '');
  const [cat, setCat] = useState(risk?.categoryId ?? '');
  const [l, setL] = useState(risk?.likelihood ?? 3);
  const [i, setI] = useState(risk?.impact ?? 3);
  const [response, setResponse] = useState<string>(risk?.response ?? '');
  const [plan, setPlan] = useState(risk?.responsePlan ?? '');
  const [owner, setOwner] = useState<Person | null>(null);
  const [shown, setShown] = useState(false);
  const ownerId = owner?.id ?? risk?.ownerId ?? me.data?.user.id;
  const threshold = project?.escalationThreshold ?? 15;
  const ok = title.trim().length >= 3 && !!ownerId;
  const body = {
    title: title.trim(),
    ownerId,
    likelihood: l,
    impact: i,
    ...(cause.trim() ? { cause: cause.trim() } : {}),
    ...(consequence.trim() ? { consequence: consequence.trim() } : {}),
    ...(risk ? { categoryId: cat || null } : cat ? { categoryId: cat } : {}),
    ...(response ? { response } : {}),
    ...(plan.trim() ? { responsePlan: plan.trim() } : {}),
  };
  const m = useApiMutation({
    fn: async () =>
      risk
        ? data<ProjectRiskDetail>(await api.PATCH('/v1/project-risks/{id}', { params: { path: { id: risk.id } }, headers: ifMatch(risk.version), body: body as never }))
        : data<ProjectRiskDetail>(await api.POST('/v1/projects/{id}/risks', { params: { path: { id: project!.id } }, body: body as never })),
    invalidate: [fk.projectRisks, fk.escalations, fk.programs, ...(project ? [fk.project(project.id)] : []), ...(risk ? [fk.projectRisk(risk.id), fk.project(risk.projectId)] : [])],
    success: (r) => (r.escalatedNow ? t('pj.escalatedNow') : risk ? t('pj.riskSaved') : t('pj.riskAdded')),
    onDone: (r) => (risk ? onClose() : toastNav(`/projects/risks/${r.id}`)),
  });
  return (
    <FormDialog
      open
      title={risk ? t('pj.editRisk') : t('pj.addRisk')}
      description={t('pj.riskIntro', { score: threshold })}
      submitLabel={risk ? t('action.save') : t('pj.addRisk')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (ok) m.mutate(undefined);
      }}
    >
      <TextField
        label={t('pj.riskTitle')}
        required
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        error={(shown && title.trim().length < 3 ? t('pj.err.name') : undefined) || m.fieldErrors.title}
      />
      <div className="form-row">
        <TextAreaField label={t('pj.cause')} rows={2} value={cause} onChange={(e) => setCause(e.target.value)} />
        <TextAreaField label={t('pj.consequence')} rows={2} value={consequence} onChange={(e) => setConsequence(e.target.value)} />
      </div>
      <SelectField
        label={t('pj.category')}
        placeholder={t('pj.uncategorised')}
        options={(cats.data ?? []).filter((c) => c.active).map((c) => ({ value: c.id, label: `${'\u2003'.repeat(c.depth)}${c.name}` }))}
        value={cat}
        onChange={(e) => setCat(e.target.value)}
      />
      <Ratings l={l} i={i} setL={setL} setI={setI} />
      <p className="small" aria-live="polite">
        {t('pj.scorePreview', { score: l * i })} {l * i >= threshold && <strong>{t('pj.willEscalate')}</strong>}
      </p>
      <PersonPicker label={t('pj.owner')} value={owner} onChange={setOwner} hint={risk ? t('pj.ownerKeep') : t('pj.ownerHint')} />
      <SelectField
        label={t('pj.response')}
        placeholder={t('pj.noResponse')}
        options={RESPONSES.map((r) => ({ value: r, label: t(`pj.responseOf.${r}`) }))}
        value={response}
        onChange={(e) => setResponse(e.target.value)}
      />
      <TextAreaField label={t('pj.responsePlan')} rows={2} value={plan} onChange={(e) => setPlan(e.target.value)} />
    </FormDialog>
  );
}

function EscalateDialog({ ids, suggested = '', invalidate = [], onClose }: { ids: string[]; suggested?: string; invalidate?: readonly (readonly unknown[])[]; onClose: (done?: boolean) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [reason, setReason] = useState(suggested);
  const [shown, setShown] = useState(false);
  const m = useApiMutation({
    fn: async () => data<Escalation>(await api.POST('/v1/project-escalations', { body: { projectRiskIds: ids, reason: reason.trim() } as never })),
    invalidate: [fk.escalations, fk.projectRisks, ...(invalidate as never[])],
    success: (r) => t('pj.escalationSent', { no: r.escalationNo }),
    onDone: (r) => {
      onClose(true);
      navigate(`/projects/escalations/${r.id}`);
    },
  });
  return (
    <FormDialog
      open
      title={t('pj.escalateTitle', { count: ids.length })}
      description={t('pj.escalateIntro')}
      submitLabel={t('pj.sendEscalation')}
      busy={m.isPending}
      error={m.formError}
      onClose={() => onClose()}
      onSubmit={() => {
        setShown(true);
        if (reason.trim().length >= 10) m.mutate(undefined);
      }}
    >
      <TextAreaField label={t('pj.reason')} required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={shown && reason.trim().length < 10 ? t('pj.err.reason') : undefined} />
    </FormDialog>
  );
}

export function ProjectRiskPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const me = useMe();
  const q = useProjectRisk(id);
  const project = useProject(q.data?.projectId ?? '');
  const cats = useCategories();
  const names = usePeopleNames(q.data ? [q.data.ownerId] : []);
  const [dialog, setDialog] = useState<'' | 'edit' | 'close' | 'escalate'>('');
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  const threshold = project.data?.escalationThreshold ?? 15;
  const canEdit = project.data ? editsProject(me.data?.user.id, project.data, p.can('PROJECT', 'CHANGE')) || r.ownerId === me.data?.user.id : r.ownerId === me.data?.user.id;
  const waiting = r.escalations.find((e) => e.status === 'pending');
  return (
    <>
      <PageHeader
        back={<Link to={`/projects/${r.project.id}`}>{r.project.name}</Link>}
        title={r.title}
        intro={
          <>
            <span className="num">{r.riskNo}</span> · {r.status === 'open' ? t('pj.open') : t('pj.closed')}
          </>
        }
        actions={
          canEdit &&
          r.status === 'open' && (
            <>
              <Button variant="primary" onClick={() => setDialog('edit')}>
                {t('pj.editRisk')}
              </Button>
              {!waiting && !r.enterpriseRiskId && <Button onClick={() => setDialog('escalate')}>{t('pj.escalate')}</Button>}
              <Button onClick={() => setDialog('close')}>{t('pj.closeRisk')}</Button>
            </>
          )
        }
      />
      {waiting && <Banner action={<Link to={`/projects/escalations/${waiting.id}`}>{t('pj.openEscalation')}</Link>}>{t('pj.waitingBanner', { no: waiting.escalationNo })}</Banner>}
      {r.escalationSuppressedBelow != null && r.status === 'open' && <p className="small muted">{t('pj.suppressed', { score: r.escalationSuppressedBelow })}</p>}
      <Facts
        items={[
          [t('pj.score'), <ScoreChip key="s" score={r.score} threshold={threshold} />],
          [t('pj.ratings'), t('pj.ratingsText', { l: t(`pj.likelihoodOf.${r.likelihood}`), i: t(`pj.impactOf.${r.impact}`) })],
          [t('pj.owner'), names(r.ownerId)],
          [t('pj.category'), r.categoryId ? (byId(cats.data).get(r.categoryId)?.name ?? '—') : t('pj.uncategorised')],
          [t('pj.response'), r.response ? t(`pj.responseOf.${r.response}`) : t('pj.noResponse')],
          [t('pj.enterprise'), r.enterpriseRiskId ? <Link to={`/risks/${r.enterpriseRiskId}`}>{t('pj.openEnterprise')}</Link> : t('pj.notLinked')],
        ]}
      />
      {(r.cause || r.consequence) && (
        <Section title={t('pj.causeConsequence')}>
          {r.cause && <p className="prose">{t('pj.causeText', { text: r.cause })}</p>}
          {r.consequence && <p className="prose">{t('pj.consequenceText', { text: r.consequence })}</p>}
        </Section>
      )}
      {r.responsePlan && (
        <Section title={t('pj.responsePlan')}>
          <p className="prose">{r.responsePlan}</p>
        </Section>
      )}
      {r.closedNote && (
        <Section title={t('pj.closedNote')}>
          <p className="prose">{r.closedNote}</p>
        </Section>
      )}
      <Section title={t('pj.escalations')}>
        {r.escalations.length === 0 ? (
          <p className="muted">{t('pj.noEscalations', { score: threshold })}</p>
        ) : (
          <ul className="plain rows">
            {r.escalations.map((e) => (
              <li key={e.id}>
                <span>
                  <Link to={`/projects/escalations/${e.id}`}>
                    <span className="num">{e.escalationNo}</span> {t(`pj.trigger.${e.triggerKind}`)}
                  </Link>
                  <span className="t__sub">
                    {t(`pj.escStatus.${e.status}`)}
                    {e.decision && ` · ${t(`pj.decisionOf.${e.decision}`)}`} · {t('pj.scoreAt', { score: e.scoreAtEscalation })} · {f.date(e.createdAt)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {dialog === 'edit' && <RiskDialog risk={r} project={project.data} onClose={() => setDialog('')} />}
      {dialog === 'close' && <CloseRiskDialog risk={r} onClose={() => setDialog('')} />}
      {dialog === 'escalate' && <EscalateDialog ids={[r.id]} invalidate={[fk.projectRisk(r.id)]} onClose={() => setDialog('')} />}
    </>
  );
}

function CloseRiskDialog({ risk, onClose }: { risk: ProjectRiskDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const [note, setNote] = useState('');
  const [shown, setShown] = useState(false);
  const m = useApiMutation({
    fn: async () =>
      data(await api.PATCH('/v1/project-risks/{id}', { params: { path: { id: risk.id } }, headers: ifMatch(risk.version), body: { status: 'closed', closedNote: note.trim() } as never })),
    invalidate: [fk.projectRisk(risk.id), fk.project(risk.projectId)],
    success: t('pj.riskClosed'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('pj.closeRisk')}
      submitLabel={t('pj.closeRisk')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (note.trim().length >= 5) m.mutate(undefined);
      }}
    >
      <TextAreaField label={t('pj.closedNote')} required rows={3} value={note} onChange={(e) => setNote(e.target.value)} error={shown && note.trim().length < 5 ? t('pj.err.riskNote') : undefined} />
    </FormDialog>
  );
}

/** UPJ-03: escalations waiting for the risk team, and those already decided. */
export function EscalationsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const [status, setStatus] = useState<EscalationStatus | ''>('pending');
  const list = useEscalations(status || undefined);
  return (
    <>
      <PageHeader title={t('pj.nav.escalations')} intro={t('pj.escalationsIntro')} />
      <div className="panel filters">
        <div className="filters__row">
          <div className="pills" role="group" aria-label={t('pj.status')}>
            {(['pending', 'accepted', 'rejected', ''] as const).map((s) => (
              <button key={s || 'all'} type="button" className="pill" aria-pressed={status === s} onClick={() => setStatus(s)}>
                {s ? t(`pj.escStatus.${s}`) : t('pj.all')}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="panel">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={status === 'pending' ? t('pj.noPending') : t('pj.noEscalationsList')} body={status === 'pending' ? t('pj.noPendingBody') : undefined} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('pj.nav.escalations')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '50%' }}>
                    {t('pj.escalation')}
                  </th>
                  <th scope="col">{t('pj.risksCount')}</th>
                  <th scope="col">{t('pj.status')}</th>
                  <th scope="col">{t('pj.raised')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <Link to={`/projects/escalations/${e.id}`} style={{ fontWeight: 600 }}>
                        <span className="num">{e.escalationNo}</span> {t(`pj.trigger.${e.triggerKind}`)}
                      </Link>
                      {e.reason && <span className="t__sub">{e.reason}</span>}
                    </td>
                    <td className="num">{e.risks}</td>
                    <td>
                      {t(`pj.escStatus.${e.status}`)}
                      {e.decision && <span className="t__sub">{t(`pj.decisionOf.${e.decision}`)}</span>}
                    </td>
                    <td>{f.shortDate(e.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

export function EscalationPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const q = useEscalation(id);
  const cats = useCategories();
  const names = usePeopleNames(q.data ? [q.data.requestedBy ?? '', q.data.decidedBy ?? ''].filter(Boolean) : []);
  const [open, setOpen] = useState(false);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const e = q.data;
  const canDecide = e.status === 'pending' && p.canAt('PROJECT', 'ESCALATE', e.orgUnitId);
  return (
    <>
      <PageHeader
        back={<Link to="/projects/escalations">{t('pj.nav.escalations')}</Link>}
        title={t('pj.escalationTitle', { no: e.escalationNo })}
        intro={
          <>
            {t(`pj.trigger.${e.triggerKind}`)} · {t(`pj.escStatus.${e.status}`)} · {f.date(e.createdAt)}
          </>
        }
        actions={
          canDecide && (
            <Button variant="primary" onClick={() => setOpen(true)}>
              {t('pj.decide')}
            </Button>
          )
        }
      />
      {e.status === 'pending' && !canDecide && <Banner>{t('pj.waitingRiskTeam')}</Banner>}
      <Facts
        items={[
          [t('pj.raisedBy'), e.requestedBy ? names(e.requestedBy) : t('pj.automatic')],
          ...(e.decision
            ? ([
                [t('pj.decision'), t(`pj.decisionOf.${e.decision}`)],
                [t('pj.decidedBy'), e.decidedAt ? t('pj.decidedText', { who: names(e.decidedBy), when: f.date(e.decidedAt) }) : '—'],
              ] as [string, string][])
            : []),
          ...(e.enterpriseRiskId
            ? ([
                [
                  t('pj.enterprise'),
                  <Link key="er" to={`/risks/${e.enterpriseRiskId}`}>
                    {t('pj.openEnterprise')}
                  </Link>,
                ],
              ] as [string, ReactNode][])
            : []),
        ]}
      />
      {e.reason && (
        <Section title={t('pj.reason')}>
          <p className="prose">{e.reason}</p>
        </Section>
      )}
      {e.comment && (
        <Section title={t('pj.decisionComment')}>
          <p className="prose">{e.comment}</p>
        </Section>
      )}
      <Section title={t('pj.escalatedRisks')}>
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t('pj.escalatedRisks')}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: '45%' }}>
                  {t('pj.risk')}
                </th>
                <th scope="col">{t('pj.project')}</th>
                <th scope="col">{t('pj.scoreThen')}</th>
                <th scope="col">{t('pj.scoreNow')}</th>
              </tr>
            </thead>
            <tbody>
              {e.items.map((i) => (
                <tr key={i.projectRiskId}>
                  <td>
                    <Link to={`/projects/risks/${i.projectRiskId}`}>{i.title}</Link>
                    <span className="t__sub">
                      <span className="num">{i.riskNo}</span>
                      {i.categoryId && ` · ${byId(cats.data).get(i.categoryId)?.name ?? ''}`}
                    </span>
                  </td>
                  <td>
                    <Link to={`/projects/${i.projectId}`}>{i.projectName}</Link>
                  </td>
                  <td>
                    <ScoreChip score={i.scoreAtEscalation} />
                  </td>
                  <td>
                    <ScoreChip score={i.score} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      {open && <DecideDialog e={e} onClose={() => setOpen(false)} />}
    </>
  );
}

function DecideDialog({ e, onClose }: { e: Escalation; onClose: () => void }) {
  const { t } = useTranslation();
  const cats = useCategories();
  const [decision, setDecision] = useState<'link' | 'create' | 'reject'>('link');
  const [risk, setRisk] = useState<PickedRisk | null>(null);
  const [title, setTitle] = useState(e.items[0]?.title ?? '');
  const [cat, setCat] = useState(e.items[0]?.categoryId ?? '');
  const [owner, setOwner] = useState<Person | null>(null);
  const [comment, setComment] = useState('');
  const [shown, setShown] = useState(false);
  const errs = {
    risk: decision === 'link' && !risk ? t('pj.err.enterpriseRisk') : undefined,
    owner: decision === 'create' && !owner ? t('pj.err.owner') : undefined,
    title: decision === 'create' && title.trim().length < 3 ? t('pj.err.name') : undefined,
    cat: decision === 'create' && !cat ? t('pj.err.category') : undefined,
    comment: decision === 'reject' && comment.trim().length < 10 ? t('pj.err.rejectReason') : undefined,
  };
  const body =
    decision === 'link'
      ? { decision, enterpriseRiskId: risk?.id, ...(comment.trim() ? { comment: comment.trim() } : {}) }
      : decision === 'create'
        ? { decision, ownerId: owner?.id, title: title.trim(), ...(cat ? { categoryId: cat } : {}), ...(comment.trim() ? { comment: comment.trim() } : {}) }
        : { decision, comment: comment.trim() };
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/project-escalations/{id}/decision', { params: { path: { id: e.id } }, body: body as never })),
    invalidate: [fk.escalation(e.id), fk.escalations, fk.projectRisks, fk.projects],
    success: t(`pj.decided.${decision}`),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('pj.decideTitle', { no: e.escalationNo })}
      description={t('pj.decideIntro')}
      submitLabel={t(`pj.decideAs.${decision}`)}
      busy={m.isPending}
      error={m.formError}
      danger={decision === 'reject'}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <fieldset className="checks">
        <legend className="field__label">{t('pj.decision')}</legend>
        {(['link', 'create', 'reject'] as const).map((d) => (
          <label key={d} className="check">
            <input type="radio" name="decision" value={d} checked={decision === d} onChange={() => setDecision(d)} />
            <span>
              {t(`pj.decisionOf.${d}`)}
              <span className="field__hint">{t(`pj.decisionHint.${d}`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {decision === 'link' && <RiskSearch label={t('pj.enterpriseRisk')} value={risk} onChange={setRisk} error={shown ? errs.risk : undefined} />}
      {decision === 'create' && (
        <>
          <TextField label={t('pj.enterpriseTitle')} required value={title} onChange={(ev) => setTitle(ev.target.value)} error={shown ? errs.title : undefined} />
          <SelectField
            label={t('pj.category')}
            required
            placeholder={t('pj.choose')}
            options={(cats.data ?? []).filter((c) => c.active).map((c) => ({ value: c.id, label: `${'\u2003'.repeat(c.depth)}${c.name}` }))}
            value={cat}
            onChange={(ev) => setCat(ev.target.value)}
            error={shown ? errs.cat : undefined}
          />
          <PersonPicker label={t('pj.enterpriseOwner')} required value={owner} onChange={setOwner} error={shown ? errs.owner : undefined} />
        </>
      )}
      <TextAreaField
        label={decision === 'reject' ? t('pj.rejectReason') : t('pj.comment')}
        required={decision === 'reject'}
        rows={3}
        hint={decision === 'reject' ? t('pj.rejectHint') : undefined}
        value={comment}
        onChange={(ev) => setComment(ev.target.value)}
        error={shown ? errs.comment : undefined}
      />
    </FormDialog>
  );
}
