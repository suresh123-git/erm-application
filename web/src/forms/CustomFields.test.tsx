import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { mockApi, renderWithApp } from '../test/helpers';
import { CustomFields, toExt, validateExt, type ExtValues } from './CustomFields';

const DEFS = [
  { id: '1', objectType: 'RISK', key: 'regulator', label: 'Regulator', dataType: 'select', required: true, options: ['RBI', 'SEBI'], active: true },
  { id: '2', objectType: 'RISK', key: 'loss_cap', label: 'Loss cap', dataType: 'number', required: false, options: [], active: true },
  { id: '3', objectType: 'RISK', key: 'board_item', label: 'Board item', dataType: 'boolean', required: false, options: [], active: true },
  { id: '4', objectType: 'RISK', key: 'old', label: 'Retired field', dataType: 'text', required: false, options: [], active: false },
  { id: '5', objectType: 'CONTROL', key: 'sox', label: 'SOX', dataType: 'boolean', required: false, options: [], active: true },
] as const;

function Harness() {
  const [v, setV] = useState<ExtValues>({});
  return (
    <>
      <CustomFields objectType="RISK" values={v} onChange={setV} />
      <output>{JSON.stringify(v)}</output>
    </>
  );
}

describe('metadata-driven custom fields', () => {
  it('renders the active fields for the object type from their definitions', async () => {
    // The metadata endpoint (readable by every signed-in user) returns this record type's fields.
    mockApi({ '/v1/metadata/RISK': { objectType: 'RISK', fields: [], customFields: DEFS.filter((d) => d.objectType === 'RISK') }, '/v1/me/permissions': [] });
    renderWithApp(<Harness />);
    expect(await screen.findByRole('combobox', { name: /Regulator/ })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Loss cap/ })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Board item' })).toBeInTheDocument();
    expect(screen.queryByText('Retired field')).toBeNull();
    expect(screen.queryByText('SOX')).toBeNull();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Regulator/ }), 'RBI');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Board item' }));
    expect(screen.getByText('{"regulator":"RBI","board_item":true}')).toBeInTheDocument();
  });

  it('shows nothing for record types without form metadata', async () => {
    mockApi({
      '/v1/metadata/RISK': () => new Response('{"code":"not_found","detail":"no"}', { status: 404, headers: { 'content-type': 'application/problem+json' } }),
      '/v1/me/permissions': [],
    });
    const { container } = renderWithApp(<Harness />);
    await screen.findByText('{}');
    expect(container.querySelector('input,select')).toBeNull();
  });

  it('validates and converts values the way the server stores them', () => {
    const defs = DEFS.filter((d) => d.objectType === 'RISK' && d.active).map((d) => ({ ...d, options: [...d.options] }));
    expect(validateExt(defs, { loss_cap: 'abc' }, i18n.t)).toEqual({ regulator: 'Enter regulator.', loss_cap: 'Loss cap must be a number.' });
    expect(toExt(defs, { regulator: 'RBI', loss_cap: '2500000', board_item: true })).toEqual({ regulator: 'RBI', loss_cap: 2500000, board_item: true });
  });
});
