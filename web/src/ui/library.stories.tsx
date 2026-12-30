import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Button } from './Button';
import { DataTable } from './DataTable';
import { Dialog } from './Dialog';
import { CheckboxField, SelectField, TextAreaField, TextField } from './Field';
import { Banner, Meter, Sparkline, Stat } from './Misc';
import { SeverityChip } from './SeverityChip';
import { Empty, ErrorState, Loading } from './States';
import { Tabs } from './Tabs';
import { Terrain } from './Terrain';
import { ApiProblem } from '../api/problem';

const meta: Meta = { title: 'Ink and brass/Library' };
export default meta;
type S = StoryObj;

export const Actions: S = {
  render: () => (
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
      <Button variant="primary">Approve</Button>
      <Button>Send back</Button>
      <Button variant="danger">Retire risk</Button>
      <Button variant="quiet">View history</Button>
      <Button variant="primary" busy>
        Saving
      </Button>
      <Button disabled>Not allowed</Button>
    </div>
  ),
};

export const Fields: S = {
  render: () => (
    <div style={{ display: 'grid', gap: 20, maxWidth: 480 }}>
      <TextField label="Risk title" hint="Say what could happen, not the cause" required />
      <TextField label="Owner email" error="Enter an email address like name@bank.in" defaultValue="asha" required />
      <SelectField label="Category" placeholder="Choose…" options={[{ value: 'fraud', label: 'External fraud' }, { value: 'tech', label: 'Technology' }]} />
      <TextAreaField label="Description" />
      <CheckboxField label="Key control" />
    </div>
  ),
};

export const Severity: S = {
  render: () => (
    <div style={{ display: 'flex', gap: 12 }}>
      <SeverityChip status band="LOW" score={4} />
      <SeverityChip status band="MEDIUM" score={9} />
      <SeverityChip status band="HIGH" score={16} />
      <SeverityChip status band="CRITICAL" score={20} />
      <SeverityChip status band={null} />
    </div>
  ),
};

const rows = [
  { id: '1', title: 'Core banking outage', no: 'RSK-0142', band: 'CRITICAL', score: 20, trend: [12, 14, 16, 16, 18, 20] },
  { id: '2', title: 'Card fraud losses', no: 'RSK-0098', band: 'HIGH', score: 15, trend: [9, 15, 11, 10, 10, 15] },
  { id: '3', title: 'Coastal branch flooding', no: 'RSK-0203', band: 'LOW', score: 4, trend: [4, 4, 4, 4, 4, 4] },
];

export const Table: S = {
  render: () => (
    <div className="panel">
      <DataTable
        caption="Risks"
        rows={rows}
        rowKey={(r) => r.id}
        initialSort={{ key: 'score', dir: 'desc' }}
        columns={[
          { key: 'risk', header: 'Risk', width: '50%', sortValue: (r) => r.title, render: (r) => (<><b>{r.title}</b><span className="t__sub">{r.no}</span></>) },
          { key: 'score', header: 'Residual', sortValue: (r) => r.score, render: (r) => <SeverityChip band={r.band} score={r.score} /> },
          { key: 'trend', header: 'Six quarters', render: (r) => <Sparkline values={r.trend} /> },
        ]}
      />
    </div>
  ),
};

export const TerrainChart: S = {
  render: () => (
    <div style={{ maxWidth: 720 }}>
      <Terrain
        title="Risks by residual likelihood and impact"
        points={[
          { id: 'a', label: 'Ransomware on payments', likelihood: 4, impact: 5, level: 'critical', from: { likelihood: 5, impact: 5 } },
          { id: 'b', label: 'Core banking outage', likelihood: 4, impact: 4, level: 'high', from: { likelihood: 4, impact: 5 } },
          { id: 'c', label: 'Payments vendor', likelihood: 3, impact: 3, level: 'medium', from: { likelihood: 3, impact: 1 } },
          { id: 'd', label: 'Coastal flooding', likelihood: 2, impact: 2, level: 'low' },
        ]}
      />
    </div>
  ),
};

export const Stats: S = {
  render: () => (
    <div className="stats">
      <Stat value={12} label="Risks you own" note="2 high, none critical" />
      <Stat value={5} label="Open actions" note="1 is overdue" tone="high" />
      <Stat value={1} label="Indicators outside limits" note="Failed UPI payments" tone="critical" />
      <div style={{ display: 'grid', gap: 8, alignContent: 'center' }}>
        <Meter label="Technology" value={16} limit={12} max={25} />
        <Meter label="Credit" value={10} limit={12} max={25} />
      </div>
    </div>
  ),
};

export const BannersAndStates: S = {
  render: () => (
    <div style={{ display: 'grid', gap: 24 }}>
      <Banner>
        <b>This workspace is moving to its own database.</b> Changes are paused for about a minute; nothing is lost.
      </Banner>
      <Banner tone="critical">
        <b>Files can’t be opened right now.</b> This workspace’s encryption key is disabled.
      </Banner>
      <Loading />
      <Empty title="No risks yet" body="Create one, or import your register from a spreadsheet." action={<Button variant="primary">New risk</Button>} />
      <ErrorState error={new ApiProblem(409, { code: 'busy', detail: 'The record is being changed by someone else; retry shortly', requestId: 'a1b2' })} onRetry={() => {}} />
    </div>
  ),
};

export const TabsAndDialog: S = {
  render: function Render() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Tabs label="Risk sections" tabs={[{ id: 'o', label: 'Overview', content: 'Overview' }, { id: 'c', label: 'Controls (3)', content: 'Controls' }, { id: 'h', label: 'History', content: 'History' }]} />
        <div style={{ marginTop: 24 }}>
          <Button onClick={() => setOpen(true)}>Retire risk</Button>
        </div>
        <Dialog open={open} title="Retire this risk?" description="Retired risks leave the register but keep their history." onClose={() => setOpen(false)} footer={<><Button onClick={() => setOpen(false)}>Cancel</Button><Button variant="danger" onClick={() => setOpen(false)}>Retire risk</Button></>}>
          <TextAreaField label="Reason" required />
        </Dialog>
      </>
    );
  },
};
