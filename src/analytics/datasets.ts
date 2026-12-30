/**
 * Reportable datasets (DWH-01, DWH-02). Each one says how to flatten its source rows into the
 * analytics store, which fields power users may query and how they are typed, which permission
 * governs it, and which change-log object types mean its rows need refreshing.
 *
 * Field names here are the only identifiers that ever reach SQL in the query engine; values are
 * always bound parameters.
 */
export type FieldType = 'text' | 'number' | 'boolean' | 'date' | 'timestamp';
export interface Field { type: FieldType; label: string }
export interface Dataset {
  label: string;
  permission: [object: string, activity: string];
  fields: Record<string, Field>;
  /** Change-log object types whose changes touch this dataset, and how to find the affected row ids. */
  sources: Record<string, 'self' | 'all' | string>;
  /** SELECT id, org_unit_id, attrs for the ids in $1 (or every row when $1 is null). */
  select: string;
  /** Fields computed at query time from stored ones, so they never go stale. */
  derived?: Record<string, { type: FieldType; label: string; sql: string }>;
}

const ids = (alias: string) => `($1::uuid[] IS NULL OR ${alias}.id = ANY($1))`;

export const DATASETS: Record<string, Dataset> = {
  risks: {
    label: 'Risks',
    permission: ['RISK', 'DISPLAY'],
    fields: {
      risk_no: { type: 'text', label: 'Risk number' }, title: { type: 'text', label: 'Title' }, status: { type: 'text', label: 'Status' },
      treatment: { type: 'text', label: 'Treatment' }, category: { type: 'text', label: 'Category' }, org_unit: { type: 'text', label: 'Org unit' },
      owner: { type: 'text', label: 'Owner' }, inherent_score: { type: 'number', label: 'Inherent score' }, inherent_band: { type: 'text', label: 'Inherent band' },
      residual_score: { type: 'number', label: 'Residual score' }, residual_band: { type: 'text', label: 'Residual band' },
      appetite_breached: { type: 'boolean', label: 'Appetite breached' }, controls: { type: 'number', label: 'Linked controls' },
      open_actions: { type: 'number', label: 'Open action plans' }, created_at: { type: 'timestamp', label: 'Created' },
    },
    sources: { RISK: 'self', ASSESSMENT: 'SELECT risk_id FROM assessment WHERE id = ANY($1)', ACTION_PLAN: "SELECT parent_id FROM action_plan WHERE id = ANY($1) AND parent_type = 'risk'", CONTROL: 'SELECT risk_id FROM risk_control WHERE control_id = ANY($1)' },
    select: `SELECT r.id, r.org_unit_id, jsonb_build_object(
        'risk_no', r.risk_no, 'title', r.title, 'status', r.status, 'treatment', r.treatment, 'category', c.code, 'org_unit', o.name, 'owner', u.name, 'owner_id', r.owner_id,
        'inherent_score', inh.score, 'inherent_band', inh.band_code, 'residual_score', res.score, 'residual_band', res.band_code,
        'appetite_breached', EXISTS (SELECT 1 FROM appetite_breach b WHERE b.tenant_id = r.tenant_id AND b.risk_id = r.id AND b.status = 'open'),
        'controls', (SELECT count(*) FROM risk_control rc WHERE rc.tenant_id = r.tenant_id AND rc.risk_id = r.id),
        'open_actions', (SELECT count(*) FROM action_plan a WHERE a.tenant_id = r.tenant_id AND a.parent_type = 'risk' AND a.parent_id = r.id AND a.status NOT IN ('done', 'cancelled')),
        'created_at', r.created_at) AS attrs
      FROM risk r JOIN risk_category c ON c.tenant_id = r.tenant_id AND c.id = r.category_id JOIN org_unit o ON o.tenant_id = r.tenant_id AND o.id = r.org_unit_id
      JOIN app_user u ON u.tenant_id = r.tenant_id AND u.id = r.owner_id
      LEFT JOIN risk_score_current inh ON inh.tenant_id = r.tenant_id AND inh.risk_id = r.id AND inh.score_type = 'inherent'
      LEFT JOIN risk_score_current res ON res.tenant_id = r.tenant_id AND res.risk_id = r.id AND res.score_type = 'residual'
     WHERE ${ids('r')}`,
  },
  issues: {
    label: 'Issues',
    permission: ['ISSUE', 'DISPLAY'],
    fields: {
      issue_no: { type: 'text', label: 'Issue number' }, title: { type: 'text', label: 'Title' }, severity: { type: 'text', label: 'Severity' },
      status: { type: 'text', label: 'Status' }, source_type: { type: 'text', label: 'Source' }, org_unit: { type: 'text', label: 'Org unit' },
      owner: { type: 'text', label: 'Owner' }, due_date: { type: 'date', label: 'Due' }, created_at: { type: 'timestamp', label: 'Raised' },
      closed_at: { type: 'timestamp', label: 'Closed' }, extensions: { type: 'number', label: 'Extensions granted' },
    },
    derived: {
      overdue: { type: 'boolean', label: 'Overdue', sql: `((a.attrs->>'status') <> 'closed' AND (a.attrs->>'due_date')::date < current_date)` },
      age_days: { type: 'number', label: 'Age (days)', sql: `(coalesce((a.attrs->>'closed_at')::timestamptz, now())::date - (a.attrs->>'created_at')::timestamptz::date)` },
    },
    sources: { ISSUE: 'self' },
    select: `SELECT i.id, i.org_unit_id, jsonb_build_object(
        'issue_no', i.issue_no, 'title', i.title, 'severity', i.severity, 'status', i.status, 'source_type', i.source_type, 'org_unit', o.name, 'owner', u.name,
        'due_date', i.due_date, 'created_at', i.created_at, 'closed_at', i.closed_at,
        'extensions', (SELECT count(*) FROM issue_extension e WHERE e.tenant_id = i.tenant_id AND e.issue_id = i.id AND e.status = 'approved')) AS attrs
      FROM issue i JOIN org_unit o ON o.tenant_id = i.tenant_id AND o.id = i.org_unit_id JOIN app_user u ON u.tenant_id = i.tenant_id AND u.id = i.owner_id
     WHERE ${ids('i')}`,
  },
  controls: {
    label: 'Controls',
    permission: ['CONTROL', 'DISPLAY'],
    fields: {
      control_no: { type: 'text', label: 'Control number' }, title: { type: 'text', label: 'Title' }, type: { type: 'text', label: 'Type' },
      nature: { type: 'text', label: 'Nature' }, frequency: { type: 'text', label: 'Frequency' }, key_control: { type: 'boolean', label: 'Key control' },
      status: { type: 'text', label: 'Status' }, org_unit: { type: 'text', label: 'Org unit' }, owner: { type: 'text', label: 'Owner' },
      risks: { type: 'number', label: 'Risks mitigated' }, last_test_result: { type: 'text', label: 'Last test result' }, last_tested_on: { type: 'timestamp', label: 'Last tested' },
    },
    sources: { CONTROL: 'self', CONTROL_TEST: 'SELECT control_id FROM control_test WHERE id = ANY($1)' },
    select: `SELECT c.id, c.org_unit_id, jsonb_build_object(
        'control_no', c.control_no, 'title', c.title, 'type', c.type, 'nature', c.nature, 'frequency', c.frequency, 'key_control', c.key_control, 'status', c.status,
        'org_unit', o.name, 'owner', u.name, 'risks', (SELECT count(*) FROM risk_control rc WHERE rc.tenant_id = c.tenant_id AND rc.control_id = c.id),
        'last_test_result', t.result, 'last_tested_on', t.updated_at) AS attrs
      FROM control c JOIN org_unit o ON o.tenant_id = c.tenant_id AND o.id = c.org_unit_id JOIN app_user u ON u.tenant_id = c.tenant_id AND u.id = c.owner_id
      LEFT JOIN LATERAL (SELECT ct.result, ct.updated_at FROM control_test ct WHERE ct.tenant_id = c.tenant_id AND ct.control_id = c.id AND ct.status = 'signed_off' ORDER BY ct.updated_at DESC LIMIT 1) t ON true
     WHERE ${ids('c')}`,
  },
  incidents: {
    label: 'Incidents',
    permission: ['INCIDENT', 'DISPLAY'],
    fields: {
      incident_no: { type: 'text', label: 'Incident number' }, title: { type: 'text', label: 'Title' }, severity: { type: 'text', label: 'Severity' },
      status: { type: 'text', label: 'Status' }, category: { type: 'text', label: 'Category' }, org_unit: { type: 'text', label: 'Org unit' },
      cyber: { type: 'boolean', label: 'Cyber' }, personal_data: { type: 'boolean', label: 'Personal data involved' },
      detected_at: { type: 'timestamp', label: 'Detected' }, closed_at: { type: 'timestamp', label: 'Closed' },
      net_loss: { type: 'number', label: 'Net loss' }, loss_currency: { type: 'text', label: 'Loss currency' },
    },
    sources: { INCIDENT: 'self' },
    // Net loss is reported only when an incident's losses are in one currency; otherwise the currency is MIXED.
    select: `SELECT i.id, i.org_unit_id, jsonb_build_object(
        'incident_no', i.incident_no, 'title', i.title, 'severity', i.severity, 'status', i.status, 'category', c.code, 'org_unit', o.name,
        'cyber', i.cyber, 'personal_data', i.personal_data_involved, 'detected_at', i.detected_at, 'closed_at', i.closed_at,
        'net_loss', CASE WHEN l.currencies = 1 THEN l.net END, 'loss_currency', CASE WHEN l.currencies > 1 THEN 'MIXED' ELSE l.currency END) AS attrs
      FROM incident i JOIN org_unit o ON o.tenant_id = i.tenant_id AND o.id = i.org_unit_id
      LEFT JOIN risk_category c ON c.tenant_id = i.tenant_id AND c.id = i.category_id
      LEFT JOIN LATERAL (SELECT count(DISTINCT e.currency) AS currencies, min(e.currency) AS currency,
                                coalesce(sum(e.amount) FILTER (WHERE e.entry_type = 'gross_loss'), 0) - coalesce(sum(e.amount) FILTER (WHERE e.entry_type IN ('recovery', 'insurance_recovery')), 0) AS net
                           FROM loss_entry e WHERE e.tenant_id = i.tenant_id AND e.incident_id = i.id) l ON true
     WHERE ${ids('i')}`,
  },
  security_findings: {
    label: 'Security findings',
    permission: ['SECURITY_FINDING', 'DISPLAY'],
    fields: {
      finding_no: { type: 'text', label: 'Finding number' }, title: { type: 'text', label: 'Title' }, kind: { type: 'text', label: 'Kind' },
      severity: { type: 'text', label: 'Severity' }, status: { type: 'text', label: 'Status' }, source: { type: 'text', label: 'Source' },
      known_exploited: { type: 'boolean', label: 'Known exploited' }, asset: { type: 'text', label: 'Asset' }, due_at: { type: 'timestamp', label: 'Fix due' },
      first_seen_at: { type: 'timestamp', label: 'First seen' }, closed_at: { type: 'timestamp', label: 'Closed' },
    },
    derived: { overdue: { type: 'boolean', label: 'Overdue', sql: `((a.attrs->>'status') = 'open' AND (a.attrs->>'due_at')::timestamptz < now())` } },
    sources: { SECURITY_FINDING: 'self', FINDING_INGEST: 'all' },
    select: `SELECT f.id, s.org_unit_id, jsonb_build_object(
        'finding_no', f.finding_no, 'title', f.title, 'kind', f.kind, 'severity', f.severity, 'status', f.status, 'source', f.source,
        'known_exploited', f.known_exploited, 'asset', s.name, 'due_at', f.due_at, 'first_seen_at', f.first_seen_at, 'closed_at', f.closed_at) AS attrs
      FROM security_finding f LEFT JOIN asset s ON s.tenant_id = f.tenant_id AND s.id = f.asset_id
     WHERE ${ids('f')}`,
  },
  vendors: {
    label: 'Vendors',
    permission: ['VENDOR', 'DISPLAY'],
    fields: {
      vendor_no: { type: 'text', label: 'Vendor number' }, name: { type: 'text', label: 'Name' }, tier: { type: 'text', label: 'Tier' },
      residual_rating: { type: 'text', label: 'Residual rating' }, status: { type: 'text', label: 'Status' }, country: { type: 'text', label: 'Country' },
      annual_spend: { type: 'number', label: 'Annual spend' }, last_assessed_on: { type: 'date', label: 'Last assessed' }, next_review_on: { type: 'date', label: 'Next review' },
      org_unit: { type: 'text', label: 'Org unit' },
    },
    sources: { VENDOR: 'self', VENDOR_ASSESSMENT: 'SELECT vendor_id FROM vendor_assessment WHERE id = ANY($1)' },
    select: `SELECT v.id, v.org_unit_id, jsonb_build_object(
        'vendor_no', v.vendor_no, 'name', v.name, 'tier', coalesce(v.tier_override, v.tier), 'residual_rating', v.residual_rating, 'status', v.status, 'country', v.country,
        'annual_spend', v.annual_spend, 'last_assessed_on', v.last_assessed_on, 'next_review_on', v.next_review_on, 'org_unit', o.name) AS attrs
      FROM vendor v JOIN org_unit o ON o.tenant_id = v.tenant_id AND o.id = v.org_unit_id
     WHERE ${ids('v')}`,
  },
};

export function fieldsOf(ds: Dataset) {
  return { ...Object.fromEntries(Object.entries(ds.fields).map(([k, f]) => [k, { ...f, derived: false }])), ...Object.fromEntries(Object.entries(ds.derived ?? {}).map(([k, f]) => [k, { type: f.type, label: f.label, derived: true }])) };
}
