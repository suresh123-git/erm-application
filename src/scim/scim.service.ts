import { createHash, randomBytes } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { badRequest, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';

/** SCIM errors use their own JSON shape (RFC 7644 §3.12), not problem+json. */
export class ScimError extends Error {
  constructor(
    readonly status: number,
    detail: string,
    readonly scimType?: string,
  ) {
    super(detail);
  }
}

export const SCIM_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCIM_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const SCIM_ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
export const SCIM_LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
export const SCIM_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

export const scimTokenCreate = z.object({
  name: z.string().trim().min(2).max(100),
  subjectFrom: z.enum(['userName', 'externalId']).default('userName'),
  defaultOrgUnitId: z.string().uuid(),
  manageRoles: z.boolean().default(false),
  // Identity providers keep the token in their own vault; a year by default, two at most.
  expiresInDays: z.number().int().min(1).max(730).default(365),
});

export interface ScimToken {
  tenantId: string;
  id: string;
  subjectFrom: 'userName' | 'externalId';
  defaultOrgUnitId: string;
  manageRoles: boolean;
}

interface UserRow {
  id: string;
  idpSubject: string;
  email: string;
  name: string;
  orgUnitId: string;
  orgUnitCode: string;
  status: string;
  version: number;
  scimExternalId: string | null;
  scimUserName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The attributes the ERM keeps from a SCIM user. Everything else the IdP sends is accepted and ignored. */
interface Incoming {
  userName?: string;
  externalId?: string | null;
  displayName?: string;
  givenName?: string;
  familyName?: string;
  formatted?: string;
  email?: string;
  active?: boolean;
  department?: string;
}

const USER_COLS = `u.id, u.idp_subject, u.email, u.name, u.org_unit_id, o.code AS org_unit_code, u.status, u.version,
  u.scim_external_id, u.scim_user_name, u.created_at, u.updated_at`;
const FROM = 'FROM app_user u JOIN org_unit o ON o.tenant_id = u.tenant_id AND o.id = u.org_unit_id';

const bool = (v: unknown): boolean => {
  if (typeof v === 'boolean') return v;
  // Microsoft Entra sends booleans as the strings "True" and "False".
  if (typeof v === 'string' && /^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  throw new ScimError(400, 'active must be a boolean', 'invalidValue');
};
const str = (v: unknown, what: string, max = 254): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new ScimError(400, `${what} must be a non-empty string`, 'invalidValue');
  return v.trim();
};

/** Reads the attributes we keep from a full SCIM User resource (POST and PUT). */
function fromResource(body: Record<string, unknown>): Incoming {
  const out: Incoming = {};
  if (body.userName !== undefined) out.userName = str(body.userName, 'userName');
  if (body.externalId !== undefined) out.externalId = body.externalId === null ? null : str(body.externalId, 'externalId', 200);
  if (typeof body.displayName === 'string') out.displayName = body.displayName.trim();
  const name = body.name as Record<string, unknown> | undefined;
  if (name && typeof name === 'object') {
    if (typeof name.givenName === 'string') out.givenName = name.givenName.trim();
    if (typeof name.familyName === 'string') out.familyName = name.familyName.trim();
    if (typeof name.formatted === 'string') out.formatted = name.formatted.trim();
  }
  const emails = Array.isArray(body.emails) ? (body.emails as { value?: unknown; primary?: unknown }[]) : [];
  const primary = emails.find((e) => e.primary === true || e.primary === 'True') ?? emails[0];
  if (primary?.value !== undefined) out.email = str(primary.value, 'emails.value').toLowerCase();
  if (body.active !== undefined) out.active = bool(body.active);
  const ent = body[SCIM_ENTERPRISE] as Record<string, unknown> | undefined;
  if (ent && typeof ent.department === 'string') out.department = ent.department.trim();
  return out;
}

/** Applies RFC 7644 §3.5.2 PATCH operations to the attributes we keep. Unknown paths are ignored. */
function fromPatch(body: Record<string, unknown>): Incoming {
  const ops = body.Operations;
  if (!Array.isArray(ops) || !ops.length) throw new ScimError(400, 'Operations is required', 'invalidSyntax');
  const out: Incoming = {};
  for (const raw of ops as { op?: unknown; path?: unknown; value?: unknown }[]) {
    const op = String(raw.op ?? '').toLowerCase();
    if (!['add', 'replace', 'remove'].includes(op)) throw new ScimError(400, `Unsupported op ${String(raw.op)}`, 'invalidSyntax');
    if (raw.path === undefined) {
      // No path: the value is a partial resource.
      if (op === 'remove' || typeof raw.value !== 'object' || raw.value === null) throw new ScimError(400, 'A value object is required', 'invalidSyntax');
      const v = raw.value as Record<string, unknown>;
      // Entra sends dotted keys such as "name.givenName" inside the value object.
      // Only the attributes we keep are copied, by fixed names, so no client key becomes a property name.
      const name = new Map<string, unknown>();
      let department: unknown;
      let email: unknown;
      for (const [k, val] of Object.entries(v)) {
        if (k === `${SCIM_ENTERPRISE}:department`) department = val;
        else if (k.startsWith('name.')) name.set(k.slice(5), val);
        else if (/^emails\[.*\]\.value$/.test(k)) email = val;
      }
      const ent = (v[SCIM_ENTERPRISE] ?? {}) as Record<string, unknown>;
      Object.assign(
        out,
        fromResource({
          userName: v.userName,
          externalId: v.externalId,
          displayName: v.displayName,
          active: v.active,
          emails: email !== undefined ? [{ value: email, primary: true }] : v.emails,
          name: { ...((v.name ?? {}) as object), givenName: name.get('givenName') ?? (v.name as { givenName?: unknown } | undefined)?.givenName, familyName: name.get('familyName') ?? (v.name as { familyName?: unknown } | undefined)?.familyName, formatted: name.get('formatted') ?? (v.name as { formatted?: unknown } | undefined)?.formatted },
          [SCIM_ENTERPRISE]: { department: department ?? ent.department },
        }),
      );
      continue;
    }
    const path = String(raw.path);
    const lower = path.toLowerCase();
    const value = op === 'remove' ? undefined : raw.value;
    if (lower === 'active') {
      if (op === 'remove') throw new ScimError(400, 'active cannot be removed', 'mutability');
      out.active = bool(value);
    } else if (lower === 'username') out.userName = str(value, 'userName');
    else if (lower === 'externalid') out.externalId = op === 'remove' ? null : str(value, 'externalId', 200);
    else if (lower === 'displayname' && op !== 'remove') out.displayName = str(value, 'displayName', 200);
    else if (lower === 'name.givenname' && op !== 'remove') out.givenName = str(value, 'name.givenName', 200);
    else if (lower === 'name.familyname' && op !== 'remove') out.familyName = str(value, 'name.familyName', 200);
    else if (lower === 'name.formatted' && op !== 'remove') out.formatted = str(value, 'name.formatted', 200);
    else if (lower === 'name' && value && typeof value === 'object') Object.assign(out, fromResource({ name: value }));
    else if (lower.startsWith('emails') && op !== 'remove') {
      const v = Array.isArray(value) ? (value[0] as { value?: unknown })?.value : typeof value === 'object' && value ? (value as { value?: unknown }).value : value;
      out.email = str(v, 'emails.value').toLowerCase();
    } else if (lower === `${SCIM_ENTERPRISE}:department`.toLowerCase()) {
      if (op !== 'remove') out.department = str(value, 'department', 200);
    }
  }
  return out;
}

const FILTER = /^\s*(userName|externalId|id|emails(?:\.value)?)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;

@Injectable()
export class ScimService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
  ) {}

  // ---------- tokens (managed through the normal API by an administrator) ----------

  async createToken(q: Tx, actor: string, input: z.infer<typeof scimTokenCreate>) {
    if (!(await q.one('SELECT 1 FROM org_unit WHERE id = $1', [input.defaultOrgUnitId]))) throw badRequest('invalid_org_unit', 'The org unit does not exist');
    const id = newId();
    const token = `scim_${randomBytes(32).toString('base64url')}`;
    await q.query(
      `INSERT INTO scim_token (tenant_id, id, name, token_hash, subject_from, default_org_unit_id, manage_roles, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(days => $9))`,
      [q.tenantId, id, input.name, hash(token), input.subjectFrom, input.defaultOrgUnitId, input.manageRoles, actor, input.expiresInDays],
    );
    await this.audit.record(q, { objectType: 'SCIM_TOKEN', objectId: id, action: 'create', after: { name: input.name, subjectFrom: input.subjectFrom, manageRoles: input.manageRoles } });
    await this.events.record(q, 'scim.token_created', { tokenId: id, name: input.name, manageRoles: input.manageRoles });
    // The token is shown once. Only its hash is stored.
    return { ...(await this.getToken(q, id)), token };
  }

  async getToken(q: Tx, id: string) {
    const row = await q.one(
      'SELECT id, name, subject_from, default_org_unit_id, manage_roles, created_at, last_used_at, revoked_at, expires_at FROM scim_token WHERE id = $1',
      [id],
    );
    if (!row) throw notFound('SCIM token');
    return row;
  }

  listTokens(q: Tx) {
    return q.query('SELECT id, name, subject_from, default_org_unit_id, manage_roles, created_at, last_used_at, revoked_at, expires_at FROM scim_token ORDER BY created_at');
  }

  async revokeToken(q: Tx, id: string) {
    await this.getToken(q, id);
    await q.query('UPDATE scim_token SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1', [id]);
    await this.audit.record(q, { objectType: 'SCIM_TOKEN', objectId: id, action: 'update', before: { revoked: false }, after: { revoked: true } });
    await this.events.record(q, 'scim.token_revoked', { tokenId: id });
    return this.getToken(q, id);
  }

  /** Resolves a bearer token to its tenant and settings, or null. */
  async authenticate(bearer: string): Promise<ScimToken | null> {
    const hit = await this.db.global((q) => q.one<{ tenantId: string; tokenId: string }>('SELECT * FROM app_scim_token_lookup($1)', [hash(bearer)]));
    if (!hit) return null;
    return this.db.txAs(hit.tenantId, null, async (q) => {
      const t = await q.one<{ subjectFrom: 'userName' | 'externalId'; defaultOrgUnitId: string; manageRoles: boolean; lastUsedAt: Date | null }>(
        'SELECT subject_from, default_org_unit_id, manage_roles, last_used_at FROM scim_token WHERE id = $1',
        [hit.tokenId],
      );
      if (!t) return null;
      // Record use at most once a minute, so a large sync does not rewrite the row per request.
      if (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > 60_000) await q.query('UPDATE scim_token SET last_used_at = now() WHERE id = $1', [hit.tokenId]);
      return { tenantId: hit.tenantId, id: hit.tokenId, subjectFrom: t.subjectFrom, defaultOrgUnitId: t.defaultOrgUnitId, manageRoles: t.manageRoles };
    });
  }

  // ---------- Users ----------

  private resource(u: UserRow, base: string) {
    return {
      schemas: [SCIM_USER, SCIM_ENTERPRISE],
      id: u.id,
      externalId: u.scimExternalId ?? undefined,
      userName: u.scimUserName ?? u.idpSubject,
      displayName: u.name,
      name: { formatted: u.name },
      emails: [{ value: u.email, type: 'work', primary: true }],
      active: u.status === 'active',
      [SCIM_ENTERPRISE]: { department: u.orgUnitCode },
      meta: {
        resourceType: 'User',
        created: u.createdAt.toISOString(),
        lastModified: u.updatedAt.toISOString(),
        version: `W/"${u.version}"`,
        location: `${base}/Users/${u.id}`,
      },
    };
  }

  private async user(q: Tx, id: string): Promise<UserRow> {
    const u = /^[0-9a-f-]{36}$/i.test(id) ? await q.one<UserRow>(`SELECT ${USER_COLS} ${FROM} WHERE u.id = $1 AND u.erased_at IS NULL`, [id]) : null;
    if (!u) throw new ScimError(404, `User ${id} not found`);
    return u;
  }

  async listUsers(t: ScimToken, base: string, filter: string | undefined, startIndex: number, count: number) {
    return this.db.txAs(t.tenantId, null, async (q) => {
      let where = 'u.erased_at IS NULL';
      const args: unknown[] = [];
      if (filter) {
        const m = FILTER.exec(filter);
        if (!m) throw new ScimError(400, 'Only "<attribute> eq \\"value\\"" filters on userName, externalId, id or emails are supported', 'invalidFilter');
        const attr = m[1]!.toLowerCase();
        const value = m[2]!.replace(/\\(.)/g, '$1');
        args.push(value);
        if (attr === 'username') {
          // Users created before SCIM was connected match on their sign-in subject or email.
          where += ' AND (lower(u.scim_user_name) = lower($1) OR (u.scim_user_name IS NULL AND (lower(u.idp_subject) = lower($1) OR u.email = lower($1))))';
        } else if (attr === 'externalid') where += ' AND u.scim_external_id = $1';
        else if (attr === 'id') where += ' AND u.id::text = $1';
        else where += ' AND u.email = lower($1)';
      }
      const total = (await q.one<{ n: number }>(`SELECT count(*)::int AS n ${FROM} WHERE ${where}`, args))!.n;
      const rows = await q.query<UserRow>(`SELECT ${USER_COLS} ${FROM} WHERE ${where} ORDER BY u.created_at, u.id OFFSET $${args.length + 1} LIMIT $${args.length + 2}`, [
        ...args,
        startIndex - 1,
        count,
      ]);
      return { schemas: [SCIM_LIST], totalResults: total, startIndex, itemsPerPage: rows.length, Resources: rows.map((r) => this.resource(r, base)) };
    });
  }

  getUser(t: ScimToken, base: string, id: string) {
    return this.db.txAs(t.tenantId, null, async (q) => this.resource(await this.user(q, id), base));
  }

  private async orgFor(q: Tx, t: ScimToken, department: string | undefined, current?: string): Promise<string> {
    if (department) {
      const o = await q.one<{ id: string }>('SELECT id FROM org_unit WHERE lower(code) = lower($1) OR lower(name) = lower($1) ORDER BY (lower(code) = lower($1)) DESC LIMIT 1', [department]);
      if (o) return o.id;
    }
    return current ?? t.defaultOrgUnitId;
  }

  private displayName(i: Incoming, fallback: string): string {
    const n = i.displayName || i.formatted || [i.givenName, i.familyName].filter(Boolean).join(' ') || fallback;
    return n.slice(0, 200);
  }

  async createUser(t: ScimToken, base: string, body: Record<string, unknown>) {
    const i = fromResource(body);
    const userName = i.userName;
    if (!userName) throw new ScimError(400, 'userName is required', 'invalidValue');
    const email = i.email ?? (userName.includes('@') ? userName.toLowerCase() : undefined);
    if (!email || !z.string().email().safeParse(email).success) throw new ScimError(400, 'A valid email is required (emails or an email-shaped userName)', 'invalidValue');
    const subject = t.subjectFrom === 'externalId' ? i.externalId : i.userName;
    if (!subject) throw new ScimError(400, 'externalId is required: this connection signs users in by externalId', 'invalidValue');
    return this.db.txAs(t.tenantId, null, async (q) => {
      const taken = await q.one<{ id: string; linked: boolean }>(
        `SELECT id, (scim_user_name IS NOT NULL OR scim_external_id IS NOT NULL) AS linked FROM app_user
          WHERE erased_at IS NULL AND (lower(scim_user_name) = lower($1) OR ($2::text IS NOT NULL AND scim_external_id = $2) OR lower(idp_subject) = lower($3))
          ORDER BY linked DESC LIMIT 1`,
        [i.userName, i.externalId ?? null, subject],
      );
      if (taken?.linked) throw new ScimError(409, `User ${i.userName} already exists`, 'uniqueness');
      const orgUnitId = await this.orgFor(q, t, i.department);
      const active = i.active ?? true;
      if (taken) {
        // A user created by hand or by the HRIS feed before SCIM was connected: link it, don't duplicate it.
        const before = await this.user(q, taken.id);
        await q.query(
          `UPDATE app_user SET scim_user_name = $2, scim_external_id = $3, email = $4, name = $5, org_unit_id = $6, status = $7,
                  provisioned_by = 'scim', version = version + 1, updated_at = now() WHERE id = $1`,
          [taken.id, i.userName, i.externalId ?? null, email, this.displayName(i, before.name), orgUnitId, active ? 'active' : 'inactive'],
        );
        const after = await this.user(q, taken.id);
        await this.audit.record(q, { objectType: 'USER', objectId: taken.id, action: 'update', before: plain(before), after: { ...plain(after), source: 'scim' } });
        return { status: HttpStatus.CREATED, body: this.resource(after, base) };
      }
      const id = newId();
      await q.query(
        `INSERT INTO app_user (tenant_id, id, idp_subject, email, name, org_unit_id, status, scim_user_name, scim_external_id, provisioned_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'scim')`,
        [t.tenantId, id, subject, email, this.displayName(i, userName), orgUnitId, active ? 'active' : 'inactive', userName, i.externalId ?? null],
      );
      const row = await this.user(q, id);
      await this.audit.record(q, { objectType: 'USER', objectId: id, action: 'create', after: { ...plain(row), source: 'scim' } });
      await this.events.record(q, 'scim.user_provisioned', { userId: id });
      return { status: HttpStatus.CREATED, body: this.resource(row, base) };
    });
  }

  /** PUT replaces the resource; PATCH changes named attributes. Both end here. */
  async updateUser(t: ScimToken, base: string, id: string, body: Record<string, unknown>, mode: 'put' | 'patch', ifMatch?: string) {
    const i = mode === 'put' ? fromResource(body) : fromPatch(body);
    return this.db.txAs(t.tenantId, null, async (q) => {
      const cur = await this.user(q, id);
      if (ifMatch && ifMatch !== '*' && ifMatch.replace(/^W\//, '').replace(/"/g, '') !== String(cur.version)) {
        throw new ScimError(412, 'The user changed since it was read', undefined);
      }
      if (mode === 'put' && !i.userName) throw new ScimError(400, 'userName is required', 'invalidValue');
      if (i.email !== undefined && !z.string().email().safeParse(i.email).success) throw new ScimError(400, 'emails.value is not a valid email', 'invalidValue');
      const next = {
        userName: i.userName ?? cur.scimUserName ?? cur.idpSubject,
        externalId: i.externalId !== undefined ? i.externalId : cur.scimExternalId,
        email: i.email ?? cur.email,
        name: i.displayName || i.formatted || i.givenName || i.familyName ? this.displayName(i, cur.name) : cur.name,
        orgUnitId: i.department !== undefined ? await this.orgFor(q, t, i.department, cur.orgUnitId) : cur.orgUnitId,
        status: i.active === undefined ? cur.status : i.active ? 'active' : 'inactive',
      };
      if (cur.status === 'active' && next.status === 'inactive') await this.assertNotLastAdmin(q, cur.id);
      if (next.userName !== (cur.scimUserName ?? cur.idpSubject)) {
        const clash = await q.one('SELECT 1 FROM app_user WHERE id <> $1 AND lower(scim_user_name) = lower($2)', [cur.id, next.userName]);
        if (clash) throw new ScimError(409, `userName ${next.userName} is taken`, 'uniqueness');
      }
      // The sign-in subject never changes after creation: changing it would let a rename take over an identity.
      await q.query(
        `UPDATE app_user SET scim_user_name = $2, scim_external_id = $3, email = $4, name = $5, org_unit_id = $6, status = $7,
                provisioned_by = coalesce(provisioned_by, 'scim'), version = version + 1, updated_at = now() WHERE id = $1`,
        [cur.id, next.userName, next.externalId, next.email, next.name, next.orgUnitId, next.status],
      );
      const after = await this.user(q, cur.id);
      await this.audit.record(q, { objectType: 'USER', objectId: cur.id, action: 'update', before: plain(cur), after: { ...plain(after), source: 'scim' } });
      if (cur.status !== after.status) await this.events.record(q, 'iam.user_status_changed', { userId: cur.id, status: after.status, source: 'scim' });
      return this.resource(after, base);
    });
  }

  /** DELETE deactivates: history, ownership and audit trail stay intact. Erasure is a separate, deliberate step. */
  async deleteUser(t: ScimToken, id: string) {
    await this.db.txAs(t.tenantId, null, async (q) => {
      const cur = await this.user(q, id);
      if (cur.status === 'inactive') return;
      await this.assertNotLastAdmin(q, cur.id);
      await q.query("UPDATE app_user SET status = 'inactive', version = version + 1, updated_at = now() WHERE id = $1", [cur.id]);
      await this.audit.record(q, { objectType: 'USER', objectId: cur.id, action: 'update', before: { status: cur.status }, after: { status: 'inactive', source: 'scim' } });
      await this.events.record(q, 'iam.user_status_changed', { userId: cur.id, status: 'inactive', source: 'scim' });
    });
  }

  private async assertNotLastAdmin(q: Tx, userId: string) {
    const others = await q.one<{ n: number }>(
      `SELECT count(DISTINCT ur.user_id)::int AS n FROM user_role ur JOIN role r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
         JOIN app_user u ON u.tenant_id = ur.tenant_id AND u.id = ur.user_id
        WHERE r.code = 'TENANT_ADMIN' AND u.status = 'active' AND ur.user_id <> $1`,
      [userId],
    );
    const isAdmin = await q.one(
      "SELECT 1 FROM user_role ur JOIN role r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id WHERE r.code = 'TENANT_ADMIN' AND ur.user_id = $1",
      [userId],
    );
    if (isAdmin && others!.n === 0) throw new ScimError(409, 'This is the last active tenant administrator; assign another before deactivating', 'mutability');
  }

  // ---------- Groups = roles ----------

  private async group(q: Tx, id: string, base: string) {
    const r = /^[0-9a-f-]{36}$/i.test(id) ? await q.one<{ id: string; code: string; name: string }>('SELECT id, code, name FROM role WHERE id = $1', [id]) : null;
    if (!r) throw new ScimError(404, `Group ${id} not found`);
    const members = await q.query<{ userId: string; name: string }>(
      `SELECT DISTINCT ur.user_id, u.name FROM user_role ur JOIN app_user u ON u.tenant_id = ur.tenant_id AND u.id = ur.user_id
        JOIN org_unit o ON o.tenant_id = ur.tenant_id AND o.id = ur.scope_org_id
        WHERE ur.role_id = $1 AND o.parent_id IS NULL ORDER BY ur.user_id`,
      [r.id],
    );
    return {
      schemas: [SCIM_GROUP],
      id: r.id,
      displayName: r.code,
      members: members.map((m) => ({ value: m.userId, display: m.name, $ref: `${base}/Users/${m.userId}` })),
      meta: { resourceType: 'Group', location: `${base}/Groups/${r.id}` },
    };
  }

  listGroups(t: ScimToken, base: string, filter: string | undefined) {
    return this.db.txAs(t.tenantId, null, async (q) => {
      let rows = await q.query<{ id: string; code: string }>('SELECT id, code FROM role ORDER BY code');
      if (filter) {
        const m = /^\s*displayName\s+eq\s+"([^"]*)"\s*$/i.exec(filter);
        if (!m) throw new ScimError(400, 'Only displayName eq "value" filters are supported on Groups', 'invalidFilter');
        rows = rows.filter((r) => r.code.toLowerCase() === m[1]!.toLowerCase());
      }
      const Resources = [];
      for (const r of rows) Resources.push(await this.group(q, r.id, base));
      return { schemas: [SCIM_LIST], totalResults: Resources.length, startIndex: 1, itemsPerPage: Resources.length, Resources };
    });
  }

  getGroup(t: ScimToken, base: string, id: string) {
    return this.db.txAs(t.tenantId, null, (q) => this.group(q, id, base));
  }

  /**
   * Group membership changes become tenant-wide role assignments, only when the connection allows it.
   * Existing scoped assignments made in the ERM are never touched.
   */
  async patchGroup(t: ScimToken, base: string, id: string, body: Record<string, unknown>) {
    if (!t.manageRoles) throw new ScimError(403, 'This SCIM connection may not change roles. Enable manageRoles on the token to allow it.');
    const ops = body.Operations;
    if (!Array.isArray(ops) || !ops.length) throw new ScimError(400, 'Operations is required', 'invalidSyntax');
    return this.db.txAs(t.tenantId, null, async (q) => {
      const g = await this.group(q, id, base);
      const root = (await q.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL'))!.id;
      for (const raw of ops as { op?: string; path?: string; value?: unknown }[]) {
        const op = String(raw.op ?? '').toLowerCase();
        const path = String(raw.path ?? '');
        if (!/^members/i.test(path) && !(op !== 'remove' && raw.value && typeof raw.value === 'object' && 'members' in raw.value)) {
          if (/^displayname$/i.test(path)) throw new ScimError(400, 'Role names are managed in the ERM', 'mutability');
          throw new ScimError(400, 'Only members can be changed', 'invalidPath');
        }
        const filterMatch = /^members\[value eq "([^"]+)"\]$/i.exec(path);
        const values: string[] = filterMatch
          ? [filterMatch[1]!]
          : ((Array.isArray(raw.value) ? raw.value : ((raw.value as { members?: unknown[] })?.members ?? [])) as { value?: string }[]).map((m) => String(m.value));
        for (const userId of values) {
          await this.user(q, userId);
          if (op === 'remove') {
            if (g.displayName === 'TENANT_ADMIN') await this.assertNotLastAdmin(q, userId);
            const rows = await q.query<{ id: string }>('DELETE FROM user_role WHERE role_id = $1 AND user_id = $2 AND scope_org_id = $3 RETURNING id', [g.id, userId, root]);
            for (const r of rows) {
              await this.audit.record(q, { objectType: 'ROLE_ASSIGNMENT', objectId: r.id, action: 'delete', before: { userId, roleCode: g.displayName, source: 'scim' } });
              await this.events.record(q, 'iam.role_revoked', { assignmentId: r.id, userId, roleCode: g.displayName, source: 'scim' });
            }
          } else {
            const exists = await q.one('SELECT 1 FROM user_role WHERE role_id = $1 AND user_id = $2 AND scope_org_id = $3', [g.id, userId, root]);
            if (exists) continue;
            const aid = newId();
            await q.query('INSERT INTO user_role (tenant_id, id, user_id, role_id, scope_org_id, include_children) VALUES ($1, $2, $3, $4, $5, true)', [t.tenantId, aid, userId, g.id, root]);
            await this.audit.record(q, { objectType: 'ROLE_ASSIGNMENT', objectId: aid, action: 'create', after: { userId, roleCode: g.displayName, scopeOrgId: root, source: 'scim' } });
            await this.events.record(q, 'iam.role_assigned', { assignmentId: aid, userId, roleCode: g.displayName, scopeOrgId: root, source: 'scim' });
          }
        }
      }
      return this.group(q, id, base);
    });
  }
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const plain = (u: UserRow) => ({ email: u.email, name: u.name, orgUnitId: u.orgUnitId, status: u.status, userName: u.scimUserName, externalId: u.scimExternalId });
