/** RFC 9457 problem details as the API returns them (handover §3: show `detail`, branch on `code`). */
export interface ProblemBody {
  type?: string;
  title?: string;
  status?: number;
  code?: string;
  detail?: string;
  requestId?: string;
  errors?: { path: string; message: string }[];
  [k: string]: unknown;
}

export class ApiProblem extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly errors: { path: string; message: string }[];
  readonly requestId?: string;
  readonly retryAfter?: number;
  readonly body: ProblemBody;

  constructor(status: number, body: ProblemBody, retryAfter?: number) {
    super(body.detail ?? body.title ?? `Request failed with status ${status}`);
    this.name = 'ApiProblem';
    this.status = status;
    this.code = body.code ?? 'error';
    this.detail = body.detail ?? body.title ?? `Request failed with status ${status}`;
    this.errors = Array.isArray(body.errors) ? body.errors : [];
    this.requestId = body.requestId;
    this.retryAfter = retryAfter;
    this.body = body;
  }

  /** Validation messages keyed by field path, ready to hand to form fields. */
  fieldErrors(): Record<string, string> {
    return Object.fromEntries(this.errors.map((e) => [e.path.replace(/^body\./, ''), e.message]));
  }
}

export async function toProblem(res: Response): Promise<ApiProblem> {
  let body: ProblemBody = {};
  try {
    const type = res.headers.get('content-type') ?? '';
    body = type.includes('json') ? ((await res.clone().json()) as ProblemBody) : { detail: (await res.clone().text()).slice(0, 300) || undefined };
  } catch {
    /* empty or unreadable body */
  }
  const ra = Number(res.headers.get('retry-after'));
  return new ApiProblem(res.status, body, Number.isFinite(ra) && ra > 0 ? ra : undefined);
}
