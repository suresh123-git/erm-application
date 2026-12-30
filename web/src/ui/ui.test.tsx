import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { axeViolations } from '../test/helpers';
import { Button } from './Button';
import { DataTable } from './DataTable';
import { Dialog } from './Dialog';
import { CheckboxField, SelectField, TextField } from './Field';
import { severityOf, SeverityChip } from './SeverityChip';
import { Tabs } from './Tabs';
import { Terrain } from './Terrain';

describe('component library', () => {
  it('fields tie label, hint and error to the control', async () => {
    const { container } = render(
      <>
        <TextField label="Risk title" hint="Say what could happen" error="Enter a title" required />
        <SelectField label="Category" options={[{ value: 'a', label: 'Fraud' }]} placeholder="Choose…" />
        <CheckboxField label="Key control" />
      </>,
    );
    const input = screen.getByRole('textbox', { name: 'Risk title' });
    expect(input).toHaveAccessibleDescription('Say what could happen Enter a title');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/Category/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('a busy button keeps its name and ignores clicks', async () => {
    const onClick = vi.fn();
    render(
      <Button busy onClick={onClick}>
        Save
      </Button>,
    );
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('tables sort from the header and announce it', async () => {
    const rows = [
      { id: '1', name: 'Card fraud', score: 15 },
      { id: '2', name: 'Outage', score: 20 },
      { id: '3', name: 'Vendor', score: 6 },
    ];
    const { container } = render(
      <DataTable
        caption="Risks"
        rows={rows}
        rowKey={(r) => r.id}
        columns={[
          { key: 'name', header: 'Risk', render: (r) => r.name, sortValue: (r) => r.name },
          { key: 'score', header: 'Score', render: (r) => r.score, sortValue: (r) => r.score, align: 'end' },
        ]}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Score/ }));
    expect(screen.getByRole('columnheader', { name: /Score/ })).toHaveAttribute('aria-sort', 'ascending');
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Vendor');
    await userEvent.click(screen.getByRole('button', { name: /Score/ }));
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Outage');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('tables show the empty state instead of an empty grid', () => {
    render(<DataTable caption="x" rows={[]} rowKey={() => ''} columns={[]} empty={<p>Nothing yet</p>} />);
    expect(screen.getByText('Nothing yet')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('tabs move with the arrow keys', async () => {
    render(
      <Tabs
        label="Risk sections"
        tabs={[
          { id: 'a', label: 'Overview', content: 'Overview body' },
          { id: 'b', label: 'Controls', content: 'Controls body' },
        ]}
      />,
    );
    screen.getByRole('tab', { name: 'Overview' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Controls' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Controls body');
  });

  it('dialogs are labelled by their title', () => {
    render(
      <Dialog open title="Retire this risk" onClose={() => {}}>
        <p>Body</p>
      </Dialog>,
    );
    expect(screen.getByRole('dialog', { name: 'Retire this risk' })).toBeInTheDocument();
  });

  it('severity always carries a word, never colour alone', () => {
    render(<SeverityChip status band="CRITICAL" score={20} />);
    expect(screen.getByText(/Critical/)).toHaveTextContent('Critical 20');
    expect(severityOf('VERY_HIGH')).toBe('critical');
    expect(severityOf('MEDIUM')).toBe('medium');
    expect(severityOf('LOW')).toBe('low');
    expect(severityOf('AMBER')).toBeNull();
  });

  it('the terrain has a text alternative with every point', async () => {
    const { container } = render(
      <MemoryRouter>
        <Terrain
          title="Risks by likelihood and impact"
          points={[
            { id: 'a', label: 'Core banking outage', likelihood: 4, impact: 4, level: 'high', from: { likelihood: 4, impact: 5 }, href: '/risks/a' },
            { id: 'b', label: 'Card fraud', likelihood: 3, impact: 5, level: 'high' },
            { id: 'c', label: 'Vendor', likelihood: 3, impact: 5, level: 'medium' },
          ]}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('group', { name: 'Risks by likelihood and impact' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Risks by likelihood and impact' })).toHaveTextContent('Core banking outage');
    expect(screen.getByRole('link', { name: 'Core banking outage' })).toHaveAttribute('href', '/risks/a');
    expect(await axeViolations(container)).toEqual([]);
  });
});
