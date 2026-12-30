import { activityLog, households, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { householdActivity } from '../households/activity';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { whileThey } from '../testing';
import { helpImprove, helpsImprove, leaveOutOfFigures } from './help-improve';

// The switch “Help improve Householdr” and the operator's own (ADR-0052 §5), on a real database
// (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const stored = async (h: PlannedHousehold) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({
        helps: households.helpsImprove,
        out: households.leftOutOfFigures,
        from: households.figuresFrom,
      })
      .from(households),
  );
  return row;
};
const logged = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx.select({ action: activityLog.action, by: activityLog.actorId }).from(activityLog),
  );

describe('helpImprove', () => {
  it('is on until a head switches it off, and the log says that they changed it', async () => {
    const h = await plannedHousehold(db);
    expect(await helpsImprove(h.head)).toEqual({ ok: true, on: true });
    expect(await helpImprove(h.head, { on: false })).toEqual({ ok: true });
    expect(await helpsImprove(h.head)).toEqual({ ok: true, on: false });
    expect(await stored(h)).toEqual({ helps: false, out: false, from: null });
    expect(await logged(h)).toEqual([{ action: 'household.helpImprove', by: h.robin }]);
    // Again changes nothing, nor the log.
    expect(await helpImprove(h.head, { on: false })).toEqual({ ok: true });
    expect(await logged(h)).toHaveLength(1);
  });

  it('counts again from the next full month once it is on again', async () => {
    const h = await plannedHousehold(db);
    await helpImprove(h.head, { on: false });
    await helpImprove(h.head, { on: true });
    // The clock reads 8 October 2026.
    expect(await stored(h)).toEqual({ helps: true, out: false, from: '2026-11-01' });
  });

  it('is for heads only', async () => {
    const h = await plannedHousehold(db);
    const refused = { ok: false, error: 'not-allowed' };
    expect(await helpsImprove(h.adult)).toEqual(refused);
    expect(await helpImprove(h.adult, { on: false })).toEqual(refused);
    expect(await helpImprove(h.head, { on: 'no' })).toEqual({ ok: false, error: 'invalid' });
    expect(await stored(h)).toMatchObject({ helps: true });
  });

  it('is for who is a head when it changes, not when the request came in (ADR-0017 §2)', async () => {
    const h = await plannedHousehold(db);
    const refused = { ok: false, error: 'not-allowed' };
    for (const are of [{ role: 'adult' }, { role: 'child' }, { hasAccount: false }] as const) {
      await whileThey(h.head, are, async (someone) => {
        expect(await helpImprove(someone, { on: false })).toEqual(refused);
        // Still a head to the guard that let the request in.
        expect(await helpImprove(h.head, { on: false })).toEqual(refused);
      });
    }
    expect(await stored(h)).toMatchObject({ helps: true });
    expect(await logged(h)).toEqual([]);
  });
});

describe('leaveOutOfFigures, by the operator', () => {
  const leave = (h: PlannedHousehold, out: boolean, preview = false) =>
    leaveOutOfFigures({ db, clock: h.clock }, { household: h.householdId, out }, { preview });

  it('leaves it out without a trace in the app, which a head can’t undo', async () => {
    const h = await plannedHousehold(db);
    expect(await leave(h, true, true)).toEqual({ ok: true, changes: true });
    expect(await stored(h)).toMatchObject({ out: false });
    expect(await leave(h, true)).toEqual({ ok: true, changes: true });
    expect(await leave(h, true)).toEqual({ ok: true, changes: false });
    // The setting reads as before, and nothing is logged.
    expect(await helpsImprove(h.head)).toEqual({ ok: true, on: true });
    expect(await logged(h)).toEqual([]);
    expect(await householdActivity(h.head)).toMatchObject({ ok: true, entries: [] });
    await helpImprove(h.head, { on: false });
    await helpImprove(h.head, { on: true });
    expect(await stored(h)).toMatchObject({ helps: true, out: true });
  });

  it('counts it again from the next full month, unless a head switched it off', async () => {
    const h = await plannedHousehold(db);
    await leave(h, true);
    await helpImprove(h.head, { on: false });
    expect(await leave(h, false)).toEqual({ ok: true, changes: true });
    expect(await stored(h)).toEqual({ helps: false, out: false, from: '2026-11-01' });
  });

  it('refuses a household that isn’t there, or has closed', async () => {
    const h = await plannedHousehold(db);
    const none = { ok: false, error: 'no-household' };
    const context = { db, clock: h.clock };
    for (const household of [crypto.randomUUID(), 'Ash Lane', undefined]) {
      expect(
        await leaveOutOfFigures(context, { household, out: true }, { preview: false }),
      ).toEqual(none);
    }
    await h.inIt((tx) => tx.update(households).set({ closedAt: new Date() }));
    expect(await leave(h, true)).toEqual(none);
  });
});
