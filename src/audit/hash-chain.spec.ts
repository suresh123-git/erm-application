import { describe, expect, it } from 'vitest';
import { chainHash, diff, GENESIS, type ChainEntry } from './hash-chain.js';

const entry = (over: Partial<ChainEntry> = {}): ChainEntry => ({
  id: '01900000-0000-7000-8000-000000000001',
  tenantId: '01900000-0000-7000-8000-0000000000aa',
  objectType: 'ROLE',
  objectId: '01900000-0000-7000-8000-0000000000bb',
  action: 'update',
  actorId: null,
  requestId: 'req-1',
  occurredAt: new Date('2026-12-21T10:00:00.123Z'),
  items: [{ fieldName: 'name', oldValue: 'a', newValue: 'b' }],
  ...over,
});

describe('chainHash', () => {
  it('is deterministic and independent of item order', () => {
    const a = entry({ items: [{ fieldName: 'b', oldValue: null, newValue: '1' }, { fieldName: 'a', oldValue: null, newValue: '2' }] });
    const b = entry({ items: [{ fieldName: 'a', oldValue: null, newValue: '2' }, { fieldName: 'b', oldValue: null, newValue: '1' }] });
    expect(chainHash(GENESIS, a)).toBe(chainHash(GENESIS, b));
  });

  it('changes when any field, the previous hash or the timestamp changes', () => {
    const base = chainHash(GENESIS, entry());
    expect(chainHash('other', entry())).not.toBe(base);
    expect(chainHash(GENESIS, entry({ actorId: '01900000-0000-7000-8000-0000000000cc' }))).not.toBe(base);
    expect(chainHash(GENESIS, entry({ occurredAt: new Date('2026-12-21T10:00:00.124Z') }))).not.toBe(base);
    expect(chainHash(GENESIS, entry({ items: [{ fieldName: 'name', oldValue: 'a', newValue: 'c' }] }))).not.toBe(base);
  });
});

describe('diff', () => {
  it('lists changed fields only, ignoring bookkeeping columns', () => {
    expect(diff({ name: 'a', code: 'X', version: 1, updatedAt: 1 }, { name: 'b', code: 'X', version: 2, updatedAt: 2 })).toEqual([
      { fieldName: 'name', oldValue: 'a', newValue: 'b' },
    ]);
  });

  it('renders objects as canonical JSON so key order does not create false changes', () => {
    expect(diff({ p: { a: 1, b: 2 } }, { p: { b: 2, a: 1 } })).toEqual([]);
  });

  it('records creation and deletion as null on one side', () => {
    expect(diff(null, { name: 'n' })).toEqual([{ fieldName: 'name', oldValue: null, newValue: 'n' }]);
    expect(diff({ name: 'n' }, null)).toEqual([{ fieldName: 'name', oldValue: 'n', newValue: null }]);
  });
});
