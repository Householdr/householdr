import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { oneOffAdded, oneOffMoved } from './one-off-added';

// What the tasks page says of a one-off task just added (ADR-0006 §3, UI-12). Invented data (TEST-8).

const shelf = { name: 'Fix the shelf', from: '2026-10-14', to: '2026-10-18' };
const robin = { id: 'robin', name: 'Robin' };
const reader = { you: 'robin', alone: false, locale: 'en-BE' };
const added = 'Fix the shelf is added for 14–18 October.';
/** The range's dash and spaces differ between versions of the browser's own data. */
const plain = (text: string) => text.replace(/\s*–\s*/u, '–');

// Days this near have no year (ADR-0049 §9).
beforeAll(() => vi.useFakeTimers({ now: new Date('2026-10-08T08:00:00Z') }));
afterAll(() => vi.useRealTimers());

describe('oneOffAdded', () => {
  it.each([
    [{ in: 'published', member: robin }, `${added} You have it.`],
    [{ in: 'published', member: { id: 'kim', name: 'Kim' } }, `${added} Kim has it.`],
    [{ in: 'published', member: null }, `${added} It isn’t given to anyone yet.`],
    [{ in: 'later' }, `${added} It comes in a plan that isn’t published yet.`],
    [{ in: 'none' }, added],
  ] as const)('says when it can be done, and who has it: %j', (place, said) => {
    expect(plain(oneOffAdded({ ...shelf, place }, reader))).toBe(said);
  });

  it('says only when to someone alone (ADR-0036 §2)', () => {
    const place = { in: 'published', member: robin } as const;
    expect(plain(oneOffAdded({ ...shelf, place }, { ...reader, alone: true }))).toBe(added);
  });
});

describe('oneOffMoved (ADR-0006 §3, clarification)', () => {
  const { from, to } = shelf;
  const moved = 'The task is saved for 14–18 October.';

  it.each([
    [{ in: 'published', member: robin }, `${moved} You have it.`],
    [{ in: 'later' }, `${moved} It comes in a plan that isn’t published yet.`],
    [{ in: 'none' }, moved],
  ] as const)('says when it can be done now, and who has it: %j', (place, said) => {
    expect(plain(oneOffMoved({ from, to, place }, reader))).toBe(said);
  });

  it('says only when to someone alone (ADR-0036 §2)', () => {
    const place = { in: 'published', member: robin } as const;
    expect(plain(oneOffMoved({ from, to, place }, { ...reader, alone: true }))).toBe(moved);
  });
});
