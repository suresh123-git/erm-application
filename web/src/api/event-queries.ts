import { useQuery } from '@tanstack/react-query';
import { api, data, query, rawFetch } from './client';
import type {
  Ageing,
  AuditorDashboard,
  BoardPack,
  BoardPackRow,
  CellRisk,
  ControlOwnerDashboard,
  CroDashboard,
  ExportSchedule,
  Heatmap,
  ImportJob,
  ImportReport,
  Incident,
  IncidentDetail,
  Issue,
  IssueDetail,
  RegulatorRule,
} from './models';

export const ek = {
  incidents: ['incidents'] as const,
  incident: (id: string) => ['incidents', id] as const,
  mine: ['incidents', 'mine'] as const,
  rules: ['regulator-rules'] as const,
  issues: ['issues'] as const,
  issue: (id: string) => ['issues', id] as const,
  ageing: ['issues', 'ageing'] as const,
  heatmap: ['reports', 'heatmap'] as const,
  dash: (who: string) => ['dashboards', who] as const,
  packs: ['board-packs'] as const,
  pack: (id: string) => ['board-packs', id] as const,
  schedules: ['export-schedules'] as const,
  imports: ['imports'] as const,
  importJob: (id: string) => ['imports', id] as const,
};

export const useIncidents = (f: { status?: string; open?: 'true' | 'false' } = {}, enabled = true) =>
  useQuery({ queryKey: [...ek.incidents, 'list', f], enabled, queryFn: async () => data<Incident[]>(await api.GET('/v1/incidents', { params: query({ ...f }) })) });
export const useIncident = (id: string) => useQuery({ queryKey: ek.incident(id), queryFn: async () => data<IncidentDetail>(await api.GET('/v1/incidents/{id}', { params: { path: { id } } })) });
export const useMyIncidents = () => useQuery({ queryKey: ek.mine, queryFn: async () => data<Pick<Incident, 'id' | 'incidentNo' | 'title' | 'status' | 'severity' | 'detectedAt' | 'awareAt'>[]>(await api.GET('/v1/incidents/mine')) });
export const useRegulatorRules = (enabled = true) => useQuery({ queryKey: ek.rules, enabled, queryFn: async () => data<RegulatorRule[]>(await api.GET('/v1/regulator-rules')) });
export const useIssues = (f: { status?: string; sourceType?: string } = {}) =>
  useQuery({ queryKey: [...ek.issues, 'list', f], queryFn: async () => data<Issue[]>(await api.GET('/v1/issues', { params: query({ ...f }) })) });
export const useIssue = (id: string) => useQuery({ queryKey: ek.issue(id), queryFn: async () => data<IssueDetail>(await api.GET('/v1/issues/{id}', { params: { path: { id } } })) });
export const useAgeing = () => useQuery({ queryKey: ek.ageing, queryFn: async () => data<Ageing>(await api.GET('/v1/issues/ageing')) });

export interface HeatFilter {
  scoreType: 'inherent' | 'residual';
  orgUnitId?: string;
  categoryId?: string;
}
export const useHeatmap = (f: HeatFilter) => useQuery({ queryKey: [...ek.heatmap, f], queryFn: async () => data<Heatmap>(await api.GET('/v1/reports/heatmap', { params: query({ ...f }) })) });
export const useHeatCell = (f: HeatFilter, cell: { likelihood: number; impact: number } | null) =>
  useQuery({
    queryKey: [...ek.heatmap, 'cell', f, cell],
    enabled: !!cell,
    queryFn: async () => data<CellRisk[]>(await api.GET('/v1/reports/heatmap/cell', { params: query({ ...f, likelihood: cell!.likelihood, impact: cell!.impact }) })),
  });
export const useCroDashboard = (enabled = true) => useQuery({ queryKey: ek.dash('cro'), enabled, queryFn: async () => data<CroDashboard>(await api.GET('/v1/dashboards/cro')) });
export const useControlOwnerDashboard = (enabled = true) =>
  useQuery({ queryKey: ek.dash('control-owner'), enabled, queryFn: async () => data<ControlOwnerDashboard>(await api.GET('/v1/dashboards/control-owner')) });
export const useAuditorDashboard = (enabled = true) => useQuery({ queryKey: ek.dash('auditor'), enabled, queryFn: async () => data<AuditorDashboard>(await api.GET('/v1/dashboards/auditor')) });
export const useBoardPacks = () => useQuery({ queryKey: ek.packs, queryFn: async () => data<BoardPackRow[]>(await api.GET('/v1/board-packs')) });
export const useBoardPack = (id: string) => useQuery({ queryKey: ek.pack(id), queryFn: async () => data<BoardPack>(await api.GET('/v1/board-packs/{id}', { params: { path: { id } } })) });
export const useSchedules = () => useQuery({ queryKey: ek.schedules, queryFn: async () => data<ExportSchedule[]>(await api.GET('/v1/reports/export-schedules')) });
export const useImports = () => useQuery({ queryKey: ek.imports, queryFn: async () => data<ImportJob[]>(await api.GET('/v1/imports')) });
export const useImportReport = (id: string | null) =>
  useQuery({ queryKey: ek.importJob(id ?? ''), enabled: !!id, queryFn: async () => data<ImportReport>(await api.GET('/v1/imports/{id}', { params: { path: { id: id! } } })) });
export const useImportFields = () =>
  useQuery({ queryKey: ['imports', 'fields'], staleTime: Infinity, queryFn: async () => data<Record<'risk' | 'control', { required: string[]; optional: string[] }>>(await api.GET('/v1/imports/fields')) });

/** Downloads a file the API builds (an export, a board pack PDF) under the name the API gives it. */
export async function downloadFile(path: string, fallbackName: string) {
  const res = await rawFetch(path);
  const blob = await res.blob();
  const name = /filename="?([^";]+)"?/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Hours and minutes left on a regulator clock, or how late it is. */
export function clockText(hoursLeft: number) {
  const m = Math.round(Math.abs(hoursLeft) * 60);
  const h = Math.floor(m / 60);
  const mm = m % 60;
  const span = h >= 48 ? `${Math.round(h / 24)} d` : h > 0 ? `${h} h ${mm.toString().padStart(2, '0')} min` : `${mm} min`;
  return { late: hoursLeft < 0, span };
}

/** A small CSV reader for the import wizard: quoted fields, `,` or `;`, header row first. */
export function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      out.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    out.push(row);
  }
  const lines = out.filter((r) => r.some((c) => c.trim() !== ''));
  const headers = (lines.shift() ?? []).map((h) => h.trim());
  return { headers, rows: lines.map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()]))) };
}

export interface LossRow {
  id: string;
  incidentNo: string;
  title: string;
  orgUnitId: string;
  categoryId: string | null;
  severity: string;
  status: string;
  detectedAt: string | null;
  currency: string;
  gross: string;
  recovered: string;
  net: string;
  openProvision: string;
  lastBookedOn: string | null;
}
export const useLossRegister = (f: { from?: string; to?: string }) =>
  useQuery({ queryKey: ['loss-register', f], queryFn: async () => data<LossRow[]>(await api.GET('/v1/loss-register', { params: query({ ...f }) })) });

/** datetime-local value → ISO with the browser's offset; '' stays undefined. */
export function localToIso(v: string) {
  if (!v) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
export function nowLocal() {
  const d = new Date();
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
