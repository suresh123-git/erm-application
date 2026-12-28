import { useQuery } from '@tanstack/react-query';
import { api, data, query, rawFetch } from './client';
import type { Control, ControlLinks, ControlTest, Coverage, EvidenceDocument, EvidenceRequest, Framework, MatrixRow, Requirement } from './models';

export const ck = {
  controls: ['controls'] as const,
  control: (id: string) => ['controls', id] as const,
  links: (id: string) => ['controls', id, 'links'] as const,
  matrix: ['control-matrix'] as const,
  tests: ['control-tests'] as const,
  test: (id: string) => ['control-tests', id] as const,
  frameworks: ['frameworks'] as const,
  requirements: (id: string) => ['frameworks', id, 'requirements'] as const,
  coverage: ['compliance', 'coverage'] as const,
  docs: (type: string, id: string) => ['documents', type, id] as const,
  doc: (id: string) => ['documents', id] as const,
  requests: ['evidence-requests'] as const,
};

export interface ControlFilter {
  q?: string;
  orgUnitId?: string;
  ownerId?: string;
  key?: 'true' | 'false';
  status?: 'draft' | 'active' | 'retired';
}

export const useControls = (f: ControlFilter = {}, enabled = true) =>
  useQuery({ queryKey: [...ck.controls, 'list', f], enabled, queryFn: async () => data<Control[]>(await api.GET('/v1/controls', { params: query({ ...f }) })) });
export const useControl = (id: string) => useQuery({ queryKey: ck.control(id), queryFn: async () => data<Control>(await api.GET('/v1/controls/{id}', { params: { path: { id } } })) });
export const useControlLinks = (id: string) => useQuery({ queryKey: ck.links(id), queryFn: async () => data<ControlLinks>(await api.GET('/v1/controls/{id}/links', { params: { path: { id } } })) });
export const useMatrix = (orgUnitId?: string) =>
  useQuery({ queryKey: [...ck.matrix, orgUnitId ?? 'all'], queryFn: async () => data<MatrixRow[]>(await api.GET('/v1/control-matrix', { params: query({ orgUnitId }) })) });
export const useTests = (f: { period?: string; status?: string; controlId?: string } = {}) =>
  useQuery({ queryKey: [...ck.tests, 'list', f], queryFn: async () => data<ControlTest[]>(await api.GET('/v1/control-tests', { params: query(f) })) });
export const useTest = (id: string) => useQuery({ queryKey: ck.test(id), queryFn: async () => data<ControlTest>(await api.GET('/v1/control-tests/{id}', { params: { path: { id } } })) });
export const useFrameworks = (enabled = true) =>
  useQuery({ queryKey: ck.frameworks, enabled, staleTime: 5 * 60_000, queryFn: async () => data<Framework[]>(await api.GET('/v1/frameworks')) });
export const useRequirements = (id: string | undefined) =>
  useQuery({ queryKey: ck.requirements(id ?? ''), enabled: !!id, staleTime: 5 * 60_000, queryFn: async () => data<Requirement[]>(await api.GET('/v1/frameworks/{id}/requirements', { params: { path: { id: id! } } })) });
export const useCoverage = (frameworkId: string | undefined, orgUnitId: string | undefined) =>
  useQuery({
    queryKey: [...ck.coverage, frameworkId, orgUnitId],
    enabled: !!frameworkId && !!orgUnitId,
    queryFn: async () => data<Coverage>(await api.GET('/v1/compliance/coverage', { params: query({ frameworkId, orgUnitId }) })),
  });
export const useDocuments = (objectType: string, objectId: string) =>
  useQuery({ queryKey: ck.docs(objectType, objectId), queryFn: async () => data<EvidenceDocument[]>(await api.GET('/v1/documents', { params: query({ objectType, objectId }) })) });
export const useDocument = (id: string | null | undefined) =>
  useQuery({ queryKey: ck.doc(id ?? ''), enabled: !!id, queryFn: async () => data<EvidenceDocument>(await api.GET('/v1/documents/{id}', { params: { path: { id: id! } } })) });
export const useEvidenceRequests = () => useQuery({ queryKey: ck.requests, queryFn: async () => data<EvidenceRequest[]>(await api.GET('/v1/evidence-requests')) });

/** Uploads a file as new evidence on a record, or as a new version of an existing document. */
export async function uploadEvidence(file: File, target: { objectType: string; objectId: string; title: string } | { documentId: string }) {
  const form = new FormData();
  form.append('file', file);
  if ('documentId' in target) return (await rawFetch(`/v1/documents/${target.documentId}/versions`, { method: 'POST', body: form })).json() as Promise<EvidenceDocument>;
  form.append('objectType', target.objectType);
  form.append('objectId', target.objectId);
  form.append('title', target.title);
  return (await rawFetch('/v1/documents', { method: 'POST', body: form })).json() as Promise<EvidenceDocument>;
}

/** The preview as an object URL; the caller revokes it. Office files arrive converted to PDF. */
export async function previewUrl(id: string, version?: number) {
  const res = await rawFetch(`/v1/documents/${id}/preview${version ? `?version=${version}` : ''}`);
  const blob = await res.blob();
  return { url: URL.createObjectURL(blob), mime: res.headers.get('content-type') ?? blob.type, text: blob.type.startsWith('text/') || (res.headers.get('content-type') ?? '').startsWith('text/') ? await blob.text() : null };
}

/** Opens a short-lived signed download link. */
export async function downloadDocument(id: string, version?: number) {
  const r = data<{ url: string }>(await api.GET('/v1/documents/{id}/download-url', { params: { path: { id }, query: version ? { version } : {} } as never }));
  window.location.assign(r.url);
}

/** Periods the API accepts: 2026-Q4, 2026-H2, 2026-M11, 2026-FY. */
export const PERIOD_RE = /^\d{4}-(Q[1-4]|H[12]|M(0[1-9]|1[0-2])|FY)$/;
export function currentQuarter(d = new Date()) {
  return `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`;
}
