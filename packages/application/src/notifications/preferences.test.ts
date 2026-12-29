import { accountGuardians, accounts, passkeys, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lockWaits, managedTestAccount, settableClock } from '../testing';
import { changeNotificationPreferences, notificationPreferencesOf } from './preferences';

// An account's notification preferences (ADR-0014 §3, clarifications), on a real database
// (TEST-11). Invented accounts (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

/** When each account's settings are first saved. */
const chosen = Temporal.Instant.from('2026-10-08T08:00:00Z');

let next = 0;
/** An account of its own for each test, as its context. */
const signedIn = async () => {
  const [row] = await db
    .insert(accounts)
    .values({ name: 'Robin', email: `robin-${String(++next)}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return { db, account: row.id, clock: settableClock(chosen) };
};

const time = (text: string) => Temporal.PlainTime.from(text);

/** What the form sends: every category, the quiet hours, the fallback, and the version it saw. */
const form = {
  'plan.published': 'push-and-email',
  reminders: 'push',
  'daily-overview': 'push',
  'plan.changed': 'push',
  swaps: 'email',
  'plan.drafted': 'app',
  approvals: 'app',
  head: 'push',
  'came-of-age': 'push',
  quietStart: '22:15',
  quietEnd: '06:45',
  overviewAt: '07:15',
  emailFallback: false,
  weekSummary: false,
  version: 0,
};

describe('notificationPreferencesOf (ADR-0014 §3)', () => {
  it('gives an account that never chose the defaults: push, 21:30 to 07:30, the fallback on', async () => {
    expect(await notificationPreferencesOf(await signedIn())).toEqual({
      ok: true,
      preferences: {
        channels: {
          'plan.published': 'push',
          reminders: 'push',
          'daily-overview': 'app',
          'plan.changed': 'push',
          swaps: 'push',
          'plan.drafted': 'push',
          approvals: 'push',
          head: 'push',
          'came-of-age': 'push',
        },
        quietHours: { start: time('21:30'), end: time('07:30') },
        overviewAt: time('07:30'),
        emailFallback: true,
        weekSummarySince: null,
        version: 0,
      },
    });
  });
});

describe('changeNotificationPreferences (ADR-0014 §3, ADR-0019 §5)', () => {
  it('saves a channel for each category, the quiet hours, the overview’s time and the fallback', async () => {
    const context = await signedIn();
    expect(await changeNotificationPreferences(context, form)).toEqual({ ok: true });
    expect(await notificationPreferencesOf(context)).toEqual({
      ok: true,
      preferences: {
        channels: {
          'plan.published': 'push-and-email',
          reminders: 'push',
          'daily-overview': 'push',
          'plan.changed': 'push',
          swaps: 'email',
          'plan.drafted': 'app',
          approvals: 'app',
          head: 'push',
          'came-of-age': 'push',
        },
        quietHours: { start: time('22:15'), end: time('06:45') },
        overviewAt: time('07:15'),
        emailFallback: false,
        weekSummarySince: null,
        version: 1,
      },
    });
    // And again, from the version it saw.
    const again = { ...form, 'plan.published': 'email', emailFallback: true, version: 1 };
    expect(await changeNotificationPreferences(context, again)).toEqual({ ok: true });
    expect(await notificationPreferencesOf(context)).toMatchObject({
      preferences: {
        channels: {
          'plan.published': 'email',
          'plan.changed': 'push',
          swaps: 'email',
          'plan.drafted': 'app',
          approvals: 'app',
          head: 'push',
          'came-of-age': 'push',
        },
        emailFallback: true,
        version: 2,
      },
    });
  });

  it('keeps since when the weekly summary is on, until it is turned off (§2, clarification)', async () => {
    const context = await signedIn();
    const since = async () => {
      const result = await notificationPreferencesOf(context);
      return result.ok && (result.preferences.weekSummarySince?.toString() ?? null);
    };
    const save = async (weekSummary: boolean, version: number) => {
      const saved = await changeNotificationPreferences(context, { ...form, weekSummary, version });
      expect(saved).toEqual({ ok: true });
      context.clock.advance({ hours: 1 });
    };
    await save(true, 0);
    expect(await since()).toBe('2026-10-08T08:00:00Z');
    await save(true, 1);
    expect(await since()).toBe('2026-10-08T08:00:00Z');
    await save(false, 2);
    expect(await since()).toBeNull();
    await save(true, 3);
    expect(await since()).toBe('2026-10-08T11:00:00Z');
  });

  it('keeps each account’s apart', async () => {
    const [robin, sam] = [await signedIn(), await signedIn()];
    await changeNotificationPreferences(robin, form);
    expect(await notificationPreferencesOf(sam)).toMatchObject({
      preferences: { channels: { 'plan.published': 'push' }, version: 0 },
    });
  });

  it('says which fields aren’t valid, and saves nothing', async () => {
    const context = await signedIn();
    const wrong = {
      ...form,
      'plan.published': 'sms',
      quietStart: '25:00',
      overviewAt: '7:30',
      emailFallback: 'on',
    };
    expect(await changeNotificationPreferences(context, wrong)).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['plan.published', 'quietStart', 'overviewAt', 'emailFallback'],
    });
    expect(await changeNotificationPreferences(context, { ...form, quietEnd: '7:30' })).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['quietEnd'],
    });
    expect(await notificationPreferencesOf(context)).toMatchObject({
      preferences: { version: 0 },
    });
  });

  it('refuses quiet hours that start when they end (clarification)', async () => {
    const context = await signedIn();
    const equal = { ...form, quietStart: '07:30', quietEnd: '07:30' };
    expect(await changeNotificationPreferences(context, equal)).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['quietEnd'],
    });
  });

  it('saves nothing over a change made since, and gives the current values', async () => {
    const context = await signedIn();
    // Two devices load the defaults; the first saves.
    expect(await changeNotificationPreferences(context, form)).toEqual({ ok: true });
    const other = { ...form, 'plan.drafted': 'email', quietStart: '23:00' };
    expect(await changeNotificationPreferences(context, other)).toEqual({
      ok: false,
      error: 'conflict',
      current: {
        channels: {
          'plan.published': 'push-and-email',
          reminders: 'push',
          'daily-overview': 'push',
          'plan.changed': 'push',
          swaps: 'email',
          'plan.drafted': 'app',
          approvals: 'app',
          head: 'push',
          'came-of-age': 'push',
        },
        quietHours: { start: time('22:15'), end: time('06:45') },
        overviewAt: time('07:15'),
        emailFallback: false,
        weekSummarySince: null,
        version: 1,
      },
    });
    expect(await changeNotificationPreferences(context, { ...other, version: 3 })).toMatchObject({
      ok: false,
      error: 'conflict',
    });
    // From the current version, it saves.
    expect(await changeNotificationPreferences(context, { ...other, version: 1 })).toEqual({
      ok: true,
    });
  });
});

describe('a child’s managed account, by its guardians (ADR-0014 §3, ADR-0010 §7)', () => {
  /** An adult's account, with two factors unless said otherwise. */
  const adult = async ({ twoFactor = true } = {}) => {
    const { account } = await signedIn();
    if (twoFactor) {
      await db.insert(passkeys).values({
        ...{ userId: account, publicKey: 'a-key-no-device-holds', credentialID: account },
        ...{ counter: 0, deviceType: 'singleDevice', backedUp: false },
      });
    }
    return account;
  };
  const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
  const childsForm = {
    ...{ 'plan.published': 'push', reminders: 'push', 'plan.changed': 'app', swaps: 'app' },
    ...{
      'plan.drafted': 'app',
      approvals: 'app',
      head: 'app',
      'came-of-age': 'app',
      quietStart: '20:00',
      quietEnd: '08:00',
      'daily-overview': 'push',
      overviewAt: '07:00',
    },
    ...{ emailFallback: false, weekSummary: false, version: 0 },
  };
  const notAllowed = { ok: false, error: 'not-allowed' };

  it('starts with everything only in the app, and is every guardian’s to choose', async () => {
    const [robin, alex] = [await adult(), await adult()];
    const account = await managedTestAccount(db, { guardians: [robin, alex] });
    const by = (guardian: string) => ({ db, clock, account, guardian });
    expect(await notificationPreferencesOf(by(robin))).toMatchObject({
      preferences: {
        ...{ channels: { reminders: 'app', 'plan.published': 'app' }, version: 0 },
        ...{ emailFallback: false, quietHours: { start: time('21:30') } },
      },
    });
    expect(await changeNotificationPreferences(by(robin), childsForm)).toEqual({ ok: true });
    expect(await notificationPreferencesOf(by(alex))).toMatchObject({
      preferences: {
        ...{ channels: { reminders: 'push', swaps: 'app' }, version: 1 },
        quietHours: { start: time('20:00'), end: time('08:00') },
      },
    });
    // The other guardian's page was loaded before (ADR-0019 §5).
    expect(await changeNotificationPreferences(by(alex), childsForm)).toMatchObject({
      error: 'conflict',
    });
  });

  it('takes no e-mail, which a child never gets', async () => {
    const guardian = await adult();
    const account = await managedTestAccount(db, { guardians: [guardian] });
    const context = { db, clock, account, guardian };
    const sent = {
      ...childsForm,
      reminders: 'email',
      swaps: 'push-and-email',
      emailFallback: true,
      weekSummary: true,
    };
    expect(await changeNotificationPreferences(context, sent)).toEqual({
      ...{ ok: false, error: 'invalid' },
      fields: ['reminders', 'swaps', 'emailFallback', 'weekSummary'],
    });
  });

  it('waits for a guardianship that ends meanwhile, and then refuses (TEST-10)', async () => {
    const guardian = await adult();
    const account = await managedTestAccount(db, { guardians: [guardian] });
    let result: ReturnType<typeof changeNotificationPreferences> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(accounts).where(eq(accounts.id, account)).for('update');
      result = changeNotificationPreferences({ db, clock, account, guardian }, childsForm);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
      await tx.delete(accountGuardians).where(eq(accountGuardians.childId, account));
    });
    expect(await result).toEqual(notAllowed);
  });

  it('is nobody else’s, and an adult’s is nobody’s but their own (TEST-4)', async () => {
    const [guardian, pending, other] = [
      await adult(),
      await adult({ twoFactor: false }),
      await adult(),
    ];
    const account = await managedTestAccount(db, { guardians: [guardian, pending] });
    const tries = [
      { account, guardian: pending },
      { account, guardian: other },
      { account, guardian: account },
      { account: other, guardian },
      { account: guardian, guardian },
    ];
    for (const who of tries) {
      const context = { db, clock, ...who };
      expect(await notificationPreferencesOf(context)).toEqual(notAllowed);
      expect(await changeNotificationPreferences(context, childsForm)).toEqual(notAllowed);
    }
  });
});
