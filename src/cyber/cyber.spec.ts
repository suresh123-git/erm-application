import { describe, expect, it } from 'vitest';
import { effectiveSeverity, fromAsff, severityFromCvss } from './cyber.service.js';

describe('finding severity', () => {
  it('bands CVSS scores', () => {
    expect([9.8, 7.5, 5, 2, 0].map(severityFromCvss)).toEqual(['critical', 'high', 'medium', 'low', 'info']);
  });
  it('prefers a stated severity, and raises known-exploited ones', () => {
    expect(effectiveSeverity({ severity: 'low', cvss: 9.8, knownExploited: false }, null)).toBe('low');
    expect(effectiveSeverity({ cvss: 7.5, knownExploited: true }, { internetFacing: false })).toBe('critical');
    expect(effectiveSeverity({ cvss: 5, knownExploited: true }, { internetFacing: false })).toBe('high');
    expect(effectiveSeverity({ cvss: 5, knownExploited: true }, { internetFacing: true })).toBe('critical');
    expect(effectiveSeverity({ severity: 'info', knownExploited: true }, { internetFacing: true })).toBe('info');
  });
});

describe('AWS Security Hub (ASFF) mapping', () => {
  it('maps an Inspector vulnerability', () => {
    const f = fromAsff({
      Id: 'arn:aws:inspector2:ap-south-1:111122223333:finding/abc', Title: 'CVE-2024-3094 - xz-utils', Severity: { Label: 'CRITICAL' }, Types: ['Software and Configuration Checks/Vulnerabilities/CVE'],
      Resources: [{ Id: 'arn:aws:ec2:ap-south-1:111122223333:instance/i-0abc' }], Vulnerabilities: [{ Id: 'CVE-2024-3094', Cvss: [{ BaseScore: 10 }], ExploitAvailable: 'YES' }], RecordState: 'ACTIVE',
    });
    expect(f).toMatchObject({ kind: 'vulnerability', cve: 'CVE-2024-3094', cvss: 10, severity: 'critical', knownExploited: true, assetSource: 'aws', fixed: false });
  });
  it('maps a resolved configuration check and a threat detection', () => {
    expect(fromAsff({ Id: 'x', Title: 'S3 bucket allows public read', Severity: { Label: 'HIGH' }, Types: ['Software and Configuration Checks/AWS Security Best Practices'], Resources: [{ Id: 'arn:aws:s3:::b' }], Workflow: { Status: 'RESOLVED' } }))
      .toMatchObject({ kind: 'misconfiguration', severity: 'high', fixed: true });
    expect(fromAsff({ Id: 'y', Title: 'Unusual API calls', Severity: { Label: 'MEDIUM' }, Types: ['TTPs/Discovery'], Resources: [{ Id: 'arn:aws:iam::1:user/a' }] }).kind).toBe('siem_alert');
  });
});
