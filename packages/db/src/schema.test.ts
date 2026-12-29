import type { HouseholdCalendar, RebalancePreset, SetupStep } from '@householdr/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inHousehold, type Database, type Transaction } from './connection';
import {
  accountEmails,
  accountGuardians,
  accounts,
  credentials,
  dataExports,
  notificationPreferences,
  pushSubscriptions,
  securityRecords,
  sessions,
  twoFactors,
} from './auth-schema';
import {
  absences,
  areas,
  assignments,
  availabilityPatterns,
  awayPeriods,
  comparisons,
  households,
  members,
  notifications,
  occurrences,
  parentalConsents,
  plans,
  profileGuardians,
  schedules,
  tasks,
  temporaryShares,
  unavailabilities,
  type StoredRule,
} from './schema';
import { refusal, testDatabase } from './testing';

// The database keeps to the domain's rules as a second line of defence (ADR-0006 §1, ADR-0012 §2).

let db: Database;
let close: () => Promise<void>;
let next = 0;
const newId = () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;
type NewHousehold = Partial<typeof households.$inferInsert>;
const household = (id: string, fields: NewHousehold = {}) => ({
  id,
  name: 'Ash Lane',
  country: 'BE',
  language: 'nl',
  timeZone: 'Europe/Brussels',
  weekStartDay: 1 as const,
  ...fields,
});
// A day the domain's type rules out, to check the database refuses it too.
const outOfRange = (day: number) => day as HouseholdCalendar['weekStartDay'];
const addHousehold = (fields: NewHousehold = {}) => {
  const id = newId();
  return inHousehold(db, id, (tx) => tx.insert(households).values(household(id, fields)));
};
const addMember = (fields: Omit<typeof members.$inferInsert, 'householdId'>) => {
  const id = newId();
  return inHousehold(db, id, async (tx) => {
    await tx.insert(households).values(household(id));
    await tx.insert(members).values({ householdId: id, ...fields });
  });
};

beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

describe('households', () => {
  it('stores a household with its settings, at version 1', async () => {
    const id = newId();
    const [row] = await inHousehold(db, id, (tx) =>
      tx.insert(households).values(household(id)).returning(),
    );
    expect(row).toEqual({
      ...household(id),
      weekStartChangeFrom: null,
      helpsImprove: true,
      leftOutOfFigures: false,
      figuresFrom: null,
      weekStartPreviousDay: null,
      // In setup, with the plan timings and rebalance rate of the ADRs (ADR-0007 §2, ADR-0006 §2,
      // ADR-0002 §3).
      firstPlanWeek: null,
      startedNow: false,
      setupStep: 2,
      closedAt: null,
      deletionStoppedAt: null,
      deletionStoodStill: 0,
      lastOpenedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
      warningQueuedOn: null,
      draftHours: 48,
      publishHours: 12,
      rebalance: 'normal',
      version: 1,
    });
  });

  it('drafts before it publishes, at the latest when the week starts (ADR-0006 §2)', async () => {
    expect(await refusal(addHousehold({ draftHours: 12, publishHours: 0 }))).toBeUndefined();
    expect(await refusal(addHousehold({ draftHours: 12, publishHours: 12 }))).toBe(
      'households_plan_timings',
    );
    expect(await refusal(addHousehold({ draftHours: 12, publishHours: -1 }))).toBe(
      'households_plan_timings',
    );
  });

  it('started now only once it has started (ADR-0007 §3)', async () => {
    expect(await refusal(addHousehold({ startedNow: true }))).toBe('households_started_now');
    expect(
      await refusal(addHousehold({ startedNow: true, firstPlanWeek: '2026-10-05' })),
    ).toBeUndefined();
  });

  it('resumes setting up at one of the steps after the first (ADR-0007 §2)', async () => {
    expect(await refusal(addHousehold({ setupStep: 7 }))).toBeUndefined();
    for (const setupStep of [1, 8] as unknown as SetupStep[]) {
      expect(await refusal(addHousehold({ setupStep }))).toBe('households_setup_step');
    }
  });

  it('catches up at one of the rebalance rates (ADR-0002 §3)', async () => {
    expect(await refusal(addHousehold({ rebalance: 'slow' }))).toBeUndefined();
    expect(await refusal(addHousehold({ rebalance: 'instant' as RebalancePreset }))).toBe(
      'households_rebalance',
    );
  });

  it('needs a name, a country code, a language code and a time zone', async () => {
    expect(await refusal(addHousehold({ name: '' }))).toBe('households_name');
    expect(await refusal(addHousehold({ country: 'Belgium' }))).toBe('households_country');
    expect(await refusal(addHousehold({ country: 'be' }))).toBe('households_country');
    expect(await refusal(addHousehold({ language: 'Dutch' }))).toBe('households_language');
    expect(await refusal(addHousehold({ timeZone: '' }))).toBe('households_time_zone');
  });

  it('starts weeks on a day from 1 (Monday) to 7 (Sunday)', async () => {
    expect(await refusal(addHousehold({ weekStartDay: 7 }))).toBeUndefined();
    expect(await refusal(addHousehold({ weekStartDay: outOfRange(0) }))).toBe(
      'households_week_start_day',
    );
    expect(await refusal(addHousehold({ weekStartDay: outOfRange(8) }))).toBe(
      'households_week_start_day',
    );
  });

  it('records a change of start day from a date on the previous start day (ADR-0006 §1)', async () => {
    // Monday 12 October 2026, from Monday weeks to Thursday weeks.
    const change = {
      weekStartDay: 4,
      weekStartChangeFrom: '2026-10-12',
      weekStartPreviousDay: 1,
    } as const;
    const broken = 'households_week_start_change';
    expect(await refusal(addHousehold(change))).toBeUndefined();
    expect(await refusal(addHousehold({ ...change, weekStartPreviousDay: null }))).toBe(broken);
    expect(await refusal(addHousehold({ ...change, weekStartChangeFrom: null }))).toBe(broken);
    // Monday weeks "changing" to Monday weeks, from a Monday: no change at all.
    expect(await refusal(addHousehold({ ...change, weekStartDay: 1 }))).toBe(broken);
    expect(await refusal(addHousehold({ ...change, weekStartChangeFrom: '2026-10-13' }))).toBe(
      broken,
    );
  });
});

describe('members', () => {
  it('gives a birth date to children and to nobody else (ADR-0012 §2)', async () => {
    expect(await refusal(addMember({ name: 'Robin', role: 'head' }))).toBeUndefined();
    expect(
      await refusal(addMember({ name: 'Kim', role: 'child', birthDate: '2016-03-01' })),
    ).toBeUndefined();
    expect(await refusal(addMember({ name: 'Kim', role: 'child' }))).toBe('members_birth_date');
    expect(await refusal(addMember({ name: 'Alex', role: 'adult', birthDate: '1990-01-01' }))).toBe(
      'members_birth_date',
    );
  });

  it('keeps a share a head set within none to a full one (ADR-0001 §4)', async () => {
    expect(
      await refusal(addMember({ name: 'Alex', role: 'adult', sharePercent: 0 })),
    ).toBeUndefined();
    expect(
      await refusal(addMember({ name: 'Alex', role: 'adult', sharePercent: 100 })),
    ).toBeUndefined();
    expect(await refusal(addMember({ name: 'Alex', role: 'adult', sharePercent: 101 }))).toBe(
      'members_share_percent',
    );
    expect(await refusal(addMember({ name: 'Alex', role: 'adult', sharePercent: -1 }))).toBe(
      'members_share_percent',
    );
  });

  it('keeps a former member without an account or a share (ADR-0005 §4, clarification)', async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Sam', email: `sam-${String(++next)}@example.org`, culture: 'en-BE' })
      .returning();
    if (!account) throw new Error('No account');
    const leftAt = new Date('2026-10-08T08:00:00Z');
    expect(await refusal(addMember({ name: 'Sam', role: 'adult', leftAt }))).toBeUndefined();
    expect(
      await refusal(addMember({ name: 'Sam', role: 'adult', leftAt, accountId: account.id })),
    ).toBe('members_former');
    expect(await refusal(addMember({ name: 'Sam', role: 'adult', leftAt, sharePercent: 50 }))).toBe(
      'members_former',
    );
  });

  it('keeps which account a former member had, until the account goes (ADR-0018 §2, clarification)', async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Sam', email: `sam-${String(++next)}@example.org`, culture: 'en-BE' })
      .returning();
    if (!account) throw new Error('No account');
    const formerAccountId = account.id;
    expect(await refusal(addMember({ name: 'Sam', role: 'adult', formerAccountId }))).toBe(
      'members_former_account',
    );
    const leftAt = new Date('2026-10-08T08:00:00Z');
    const former = { name: 'Sam', role: 'adult' as const, leftAt, showsName: true };
    expect(await refusal(addMember({ ...former, formerAccountId }))).toBeUndefined();
    const id = `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
    await db.delete(accounts).where(eq(accounts.id, formerAccountId));
    // The name they chose to show stays as it was.
    expect(await inHousehold(db, id, (tx) => tx.select().from(members))).toMatchObject([
      { ...former, formerAccountId: null },
    ]);
  });

  it('names as head only a current head (ADR-0018 §2, clarification)', async () => {
    expect(
      await refusal(addMember({ name: 'Sam', role: 'head', namedHead: true })),
    ).toBeUndefined();
    expect(await refusal(addMember({ name: 'Sam', role: 'adult', namedHead: true }))).toBe(
      'members_named_head',
    );
    const leftAt = new Date('2026-10-08T08:00:00Z');
    expect(await refusal(addMember({ name: 'Sam', role: 'head', leftAt, namedHead: true }))).toBe(
      'members_named_head',
    );
  });

  it('lets only a head who is still in the household agree to delete it (ADR-0012 §6)', async () => {
    const agreedToDelete = true;
    await addMember({ name: 'Sam', role: 'head', agreedToDelete });
    const leftAt = new Date();
    for (const other of [{ role: 'adult' as const }, { role: 'head' as const, leftAt }]) {
      const refused = await refusal(addMember({ name: 'Sam', ...other, agreedToDelete }));
      expect(refused).toBe('members_agreed_to_delete');
    }
  });

  it('needs a name and a known role', async () => {
    expect(await refusal(addMember({ name: '', role: 'adult' }))).toBe('members_name');
    // Only a deleted profile has no name: a former member who never shows under one (ADR-0012 §6).
    const leftAt = new Date('2026-10-08T08:00:00Z');
    const nameless = { name: '', role: 'adult', leftAt } as const;
    expect(await refusal(addMember({ ...nameless, showsName: false }))).toBeUndefined();
    expect(await refusal(addMember({ ...nameless, showsName: true }))).toBe('members_name');
    expect(await refusal(addMember({ name: 'Alex', role: 'owner' as 'adult' }))).toBe(
      'members_role',
    );
  });

  it('link an account to one profile per household, kept when the account goes (ADR-0010 §5, §10)', async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Robin', email: `robin-${String(++next)}@example.org`, culture: 'en-BE' })
      .returning();
    if (!account) throw new Error('No account');
    const id = newId();
    const linked = (name: string) => ({
      householdId: id,
      name,
      role: 'adult' as const,
      accountId: account.id,
    });
    await inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      await tx.insert(members).values(linked('Robin'));
    });
    expect(
      await refusal(inHousehold(db, id, (tx) => tx.insert(members).values(linked('Twice')))),
    ).toBe('members_account');
    expect(
      await refusal(addMember({ name: 'Elsewhere', role: 'adult', accountId: account.id })),
    ).toBeUndefined();
    await db.delete(accounts).where(eq(accounts.id, account.id));
    const left = await inHousehold(db, id, (tx) =>
      tx.select({ name: members.name, accountId: members.accountId }).from(members),
    );
    expect(left).toEqual([{ name: 'Robin', accountId: null }]);
  });

  it('go with their household when it is deleted', async () => {
    const id = newId();
    const left = await inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      await tx.insert(members).values({ householdId: id, name: 'Robin', role: 'head' });
      await tx.delete(households);
      return tx.select().from(members);
    });
    expect(left).toEqual([]);
  });
});

describe('guardians and consents of a child’s profile (ADR-0010 §9)', () => {
  /** A household with a child's profile, and an account to be its guardian. */
  const withChild = async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Robin', email: `robin-${String(++next)}@example.org`, culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!account) throw new Error('No account');
    const householdId = newId();
    const [child] = await inHousehold(db, householdId, async (tx) => {
      await tx.insert(households).values(household(householdId));
      return tx
        .insert(members)
        .values({ householdId, name: 'Kim', role: 'child', birthDate: '2016-03-01' })
        .returning({ id: members.id });
    });
    if (!child) throw new Error('No child');
    return { householdId, memberId: child.id, accountId: account.id };
  };
  type Child = Awaited<ReturnType<typeof withChild>>;
  const consentOf = (
    { householdId, memberId, accountId }: Child,
    fields: Partial<typeof parentalConsents.$inferInsert> = {},
  ) =>
    inHousehold(db, householdId, (tx) =>
      tx.insert(parentalConsents).values({
        householdId,
        memberId,
        givenBy: accountId,
        givenAt: new Date('2026-10-08T08:00:00Z'),
        text: 'I have parental responsibility for this child, and I agree to them using Householdr.',
        language: 'en',
        ...fields,
      }),
    );
  const guardianOf = ({ householdId, memberId, accountId }: Child) =>
    inHousehold(db, householdId, (tx) =>
      tx.insert(profileGuardians).values({ householdId, memberId, accountId }),
    );

  it('detach a consent from a deleted profile only with the child’s name (ADR-0012 §2)', async () => {
    const child = await withChild();
    const profileDeletedAt = new Date('2026-10-09T08:00:00Z');
    const detached = { memberId: null, childName: 'Kim', profileDeletedAt };
    expect(await refusal(consentOf(child, detached))).toBeUndefined();
    expect(
      await refusal(consentOf(child, { ...detached, childBirthDate: '2016-03-01' })),
    ).toBeUndefined();
    for (const fields of [
      { memberId: null },
      { memberId: null, childName: 'Kim' },
      { memberId: null, profileDeletedAt },
      { ...detached, childName: '' },
      { childName: 'Kim' },
      { childBirthDate: '2016-03-01' },
      { profileDeletedAt },
    ]) {
      expect(await refusal(consentOf(child, fields))).toBe('parental_consents_child');
    }
  });

  it('detach a consent from a deleted account only with the giver’s name and address (ADR-0012 §2)', async () => {
    const child = await withChild();
    const detached = { givenBy: null, giverName: 'Robin', giverEmail: 'robin@example.org' };
    expect(await refusal(consentOf(child, detached))).toBeUndefined();
    // As the account had it, also if that was empty: it never stops the deletion.
    expect(await refusal(consentOf(child, { ...detached, giverName: '' }))).toBeUndefined();
    for (const fields of [
      { givenBy: null },
      { ...detached, giverName: null },
      { ...detached, giverEmail: null },
      { ...detached, giverEmail: '' },
      // One given by an account takes its name and address from there.
      { giverName: 'Robin' },
      { giverEmail: 'robin@example.org' },
      { giverName: 'Robin', giverEmail: 'robin@example.org' },
    ]) {
      expect(await refusal(consentOf(child, fields))).toBe('parental_consents_giver');
    }
  });

  it('keep a consent whose giver’s account is deleted, of the child’s profile still (ADR-0012 §2, §5)', async () => {
    const child = await withChild();
    await consentOf(child);
    const giver = { giverName: 'Robin', giverEmail: 'robin@example.org' };
    await inHousehold(db, child.householdId, (tx) =>
      tx.update(parentalConsents).set({ givenBy: null, ...giver }),
    );
    await db.delete(accounts).where(eq(accounts.id, child.accountId));
    const kept = await inHousehold(db, child.householdId, (tx) =>
      tx.select().from(parentalConsents),
    );
    // Its year hasn't started: the profile is still there.
    expect(kept).toMatchObject([
      { givenBy: null, ...giver, memberId: child.memberId, profileDeletedAt: null },
    ]);
  });

  it('keep a consent that has lost both, by the names it then has (ADR-0012 §2, §5)', async () => {
    const child = await withChild();
    await consentOf(child);
    const profileDeletedAt = new Date('2026-10-09T08:00:00Z');
    const kim = { childName: 'Kim', childBirthDate: '2016-03-01', profileDeletedAt };
    const giver = { giverName: 'Robin', giverEmail: 'robin@example.org' };
    // In either order, one after the other.
    await inHousehold(db, child.householdId, async (tx) => {
      await tx.update(parentalConsents).set({ memberId: null, ...kim });
      await tx.delete(members);
      await tx.update(parentalConsents).set({ givenBy: null, ...giver });
    });
    await db.delete(accounts).where(eq(accounts.id, child.accountId));
    const kept = await inHousehold(db, child.householdId, (tx) =>
      tx.select().from(parentalConsents),
    );
    expect(kept).toMatchObject([{ memberId: null, ...kim, givenBy: null, ...giver }]);
    const other = await withChild();
    await consentOf(other, { givenBy: null, ...giver });
    expect(
      await refusal(
        inHousehold(db, other.householdId, (tx) =>
          tx.update(parentalConsents).set({ memberId: null, ...kim }),
        ),
      ),
    ).toBeUndefined();
  });

  it('stay when the child’s account they are for is deleted (ADR-0010 §9, clarification)', async () => {
    const child = await withChild();
    const [mia] = await db
      .insert(accounts)
      .values({ name: 'Mia', email: `mia-${String(++next)}@example.org`, culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!mia) throw new Error('No account');
    await consentOf(child, { childAccountId: mia.id });
    await db.delete(accounts).where(eq(accounts.id, mia.id));
    expect(
      await inHousehold(db, child.householdId, (tx) => tx.select().from(parentalConsents)),
    ).toMatchObject([{ memberId: child.memberId, childAccountId: null }]);
  });

  it('keep the consent’s text, and its language as a language tag', async () => {
    const child = await withChild();
    for (const language of ['nl', 'en', 'nl-BE', 'fil', 'en-XA']) {
      expect(await refusal(consentOf(child, { language }))).toBeUndefined();
    }
    for (const language of ['', 'Dutch', 'NL', 'nl_BE', 'nl-be', 'nl-BE-x']) {
      expect(await refusal(consentOf(child, { language }))).toBe('parental_consents_language');
    }
    expect(await refusal(consentOf(child, { text: '' }))).toBe('parental_consents_text');
  });

  it('are about a profile of their own household (ADR-0008 §9)', async () => {
    const child = await withChild();
    const elsewhere = await withChild();
    // Row-level security takes the household id; the profile is another household's.
    const crossed = { ...child, memberId: elsewhere.memberId };
    expect(await refusal(consentOf(crossed))).toBe('parental_consents_member');
    expect(await refusal(guardianOf(crossed))).toBe('profile_guardians_member');
  });

  it('give a profile each guardian once', async () => {
    const child = await withChild();
    expect(await refusal(guardianOf(child))).toBeUndefined();
    expect(await refusal(guardianOf(child))).toBe('profile_guardians_account');
  });

  it('end a guardianship with the profile, or with the guardian’s account', async () => {
    const guardians = ({ householdId }: Child) =>
      inHousehold(db, householdId, (tx) => tx.select().from(profileGuardians));
    const child = await withChild();
    await guardianOf(child);
    await db.delete(accounts).where(eq(accounts.id, child.accountId));
    expect(await guardians(child)).toEqual([]);
    const other = await withChild();
    await guardianOf(other);
    await inHousehold(db, other.householdId, (tx) =>
      tx.delete(members).where(eq(members.id, other.memberId)),
    );
    expect(await guardians(other)).toEqual([]);
  });

  it('keep a consent: nothing deletes it along with what it is about (ADR-0012 §5)', async () => {
    // The record outlives the profile by a year. The code deleting a profile or a household detaches
    // it first (`detachConsents`); without that, the database refuses to lose it on the way.
    const child = await withChild();
    await consentOf(child);
    expect(
      await refusal(
        inHousehold(db, child.householdId, (tx) =>
          tx.delete(members).where(eq(members.id, child.memberId)),
        ),
      ),
    ).toBe('parental_consents_member');
    expect(await refusal(inHousehold(db, child.householdId, (tx) => tx.delete(households)))).toBe(
      'parental_consents_member',
    );
    expect(await refusal(db.delete(accounts).where(eq(accounts.id, child.accountId)))).toBe(
      'parental_consents_given_by_accounts_id_fk',
    );
  });
});

describe('schedules and tasks (ADR-0001 §1, ADR-0004)', () => {
  type NewSchedule = Omit<typeof schedules.$inferInsert, 'householdId'>;
  type NewTask = Omit<typeof tasks.$inferInsert, 'householdId' | 'scheduleId'>;
  const weekly: StoredRule = { rrule: 'FREQ=WEEKLY', start: '2026-10-08' };
  const vacuum = { name: 'Vacuum', duration: 30, timing: 'flexible', onMiss: 'roll over' } as const;
  /** A schedule in a household of its own. */
  const addSchedule = (fields: NewSchedule) => {
    const id = newId();
    return inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      return tx
        .insert(schedules)
        .values({ householdId: id, ...fields })
        .returning();
    });
  };
  /** A task on a weekly schedule, in a household of its own. */
  const addTask = (fields: Partial<NewTask> = {}) => {
    const id = newId();
    return inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      const [schedule] = await tx
        .insert(schedules)
        .values({ householdId: id, rules: [weekly] })
        .returning();
      if (!schedule) throw new Error('No schedule');
      return tx
        .insert(tasks)
        .values({ householdId: id, scheduleId: schedule.id, ...vacuum, ...fields })
        .returning();
    });
  };

  it('stores a schedule with its rules and dates, at version 1 (ADR-0004 §2)', async () => {
    const pmd: StoredRule = {
      rrule: 'FREQ=MONTHLY;BYDAY=2TU,4TU',
      start: '2026-01-01',
      season: { from: '09-01', to: '06-30' },
    };
    const [row] = await addSchedule({
      rules: [pmd, weekly],
      extraDates: ['2026-12-24'],
      exceptionDates: ['2026-12-22'],
    });
    expect(row).toMatchObject({
      rules: [pmd, weekly],
      extraDates: ['2026-12-24'],
      exceptionDates: ['2026-12-22'],
      version: 1,
    });
  });

  it('keeps rules well formed: an RRULE, a start date and both ends of a season', async () => {
    const broken = 'schedules_rules';
    const rules = (value: unknown) => ({ rules: value as StoredRule[] });
    for (const value of [
      { rrule: 'FREQ=WEEKLY', start: '2026-10-08' },
      ['FREQ=WEEKLY'],
      [{ start: '2026-10-08' }],
      [{ rrule: '', start: '2026-10-08' }],
      [{ rrule: 42, start: '2026-10-08' }],
      [{ rrule: 'FREQ=WEEKLY' }],
      [{ rrule: 'FREQ=WEEKLY', start: '8 October 2026' }],
      [{ ...weekly, season: { from: '07-01' } }],
      [{ ...weekly, season: { from: '07-01', to: 'August' } }],
      [weekly, { rrule: 'FREQ=DAILY' }],
    ]) {
      expect(await refusal(addSchedule(rules(value)))).toBe(broken);
    }
  });

  it('produces dates: from a rule, or from extra dates only', async () => {
    expect(await refusal(addSchedule({ rules: [] }))).toBe('schedules_dates');
    expect(await refusal(addSchedule({ rules: [], exceptionDates: ['2026-12-22'] }))).toBe(
      'schedules_dates',
    );
    expect(await refusal(addSchedule({ rules: [], extraDates: ['2026-12-24'] }))).toBeUndefined();
  });

  it('stores a task on its schedule, at version 1', async () => {
    const [row] = await addTask();
    expect(row).toMatchObject({ ...vacuum, version: 1 });
  });

  it('starts every task at a burden above nothing, 1.0 unless it is given one (ADR-0003 §2)', async () => {
    const [row] = await addTask();
    expect(row).toMatchObject({ prior: 1 });
    expect(
      await refusal(addTask({ name: null, template: 'clean-oven', prior: 1.5 })),
    ).toBeUndefined();
    for (const prior of [0, -1]) expect(await refusal(addTask({ prior }))).toBe('tasks_prior');
  });

  it('needs a name, a duration from a minute to a day, a timing and an on-miss policy', async () => {
    expect(await refusal(addTask({ name: '' }))).toBe('tasks_name');
    // Without a name of its own, a task follows its template's (ADR-0016 §6).
    expect(await refusal(addTask({ name: null, template: 'clean-oven' }))).toBeUndefined();
    expect(await refusal(addTask({ name: null }))).toBe('tasks_name');
    for (const duration of [1, 1440]) expect(await refusal(addTask({ duration }))).toBeUndefined();
    for (const duration of [0, -30, 1441]) {
      expect(await refusal(addTask({ duration }))).toBe('tasks_duration');
    }
    expect(await refusal(addTask({ timing: 'floating' }))).toBeUndefined();
    expect(await refusal(addTask({ timing: 'sometimes' as 'flexible' }))).toBe('tasks_timing');
    // A fixed task has its window, within 3 days of its date, and only a fixed one (ADR-0004 §4).
    const window = {
      windowFromDay: -1,
      windowFromTime: '18:00',
      windowToDay: 0,
      windowToTime: '07:00',
    };
    expect(await refusal(addTask({ timing: 'fixed', ...window }))).toBeUndefined();
    expect(await refusal(addTask({ timing: 'fixed' }))).toBe('tasks_window');
    expect(await refusal(addTask({ timing: 'fixed', ...window, windowFromDay: -4 }))).toBe(
      'tasks_window',
    );
    expect(await refusal(addTask({ timing: 'flexible', ...window }))).toBe('tasks_window');
    expect(await refusal(addTask({ onMiss: 'lapse' }))).toBeUndefined();
    expect(await refusal(addTask({ onMiss: 'skip' as 'lapse' }))).toBe('tasks_on_miss');
  });

  it('keeps a schedule while a task uses it, and both go with their household', async () => {
    const id = newId();
    const left = await inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      const [schedule] = await tx
        .insert(schedules)
        .values({ householdId: id, rules: [weekly] })
        .returning();
      if (!schedule) throw new Error('No schedule');
      await tx.insert(tasks).values({ householdId: id, scheduleId: schedule.id, ...vacuum });
      await tx.delete(households);
      return { schedules: await tx.select().from(schedules), tasks: await tx.select().from(tasks) };
    });
    expect(left).toEqual({ schedules: [], tasks: [] });
    const [task] = await addTask();
    if (!task) throw new Error('No task');
    expect(await refusal(inHousehold(db, task.householdId, (tx) => tx.delete(schedules)))).toBe(
      'tasks_schedule',
    );
  });
});

describe('plans, occurrences and assignments (ADR-0001 §1, ADR-0006)', () => {
  const window = {
    windowStart: new Date('2026-10-11T22:00:00Z'),
    windowEnd: new Date('2026-10-18T22:00:00Z'),
  };
  /** A household with a head, a weekly task and a draft for the week of 12 October. */
  const planned = async () => {
    const id = newId();
    return inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      const [member] = await tx
        .insert(members)
        .values({ householdId: id, name: 'Robin', role: 'head' })
        .returning();
      const [schedule] = await tx
        .insert(schedules)
        .values({ householdId: id, rules: [{ rrule: 'FREQ=WEEKLY', start: '2026-10-08' }] })
        .returning();
      if (!member || !schedule) throw new Error('No member or schedule');
      const [task] = await tx
        .insert(tasks)
        .values({
          householdId: id,
          scheduleId: schedule.id,
          name: 'Vacuum',
          duration: 30,
          timing: 'flexible',
          onMiss: 'roll over',
        })
        .returning();
      const [plan] = await tx
        .insert(plans)
        .values({
          householdId: id,
          weekStart: '2026-10-12',
          weekEnd: '2026-10-19',
          status: 'draft',
          draftedAt: new Date(),
        })
        .returning();
      if (!task || !plan) throw new Error('No task or plan');
      const [occurrence] = await tx
        .insert(occurrences)
        .values({ householdId: id, taskId: task.id, date: '2026-10-14', ...window })
        .returning();
      if (!occurrence) throw new Error('No occurrence');
      return { id, member, task, plan, occurrence };
    });
  };
  type Planned = Awaited<ReturnType<typeof planned>>;
  const inIt = <T>(p: Planned, work: Parameters<typeof inHousehold<T>>[2]) =>
    inHousehold(db, p.id, work);

  it('keeps one plan a week of 4 to 10 days, published with when (ADR-0006 §1–§2)', async () => {
    const p = await planned();
    expect(p.plan).toMatchObject({ status: 'draft', publishedAt: null, version: 1 });
    const add = (fields: Partial<typeof plans.$inferInsert>) =>
      inIt(p, (tx) =>
        tx.insert(plans).values({
          householdId: p.id,
          weekStart: '2026-10-19',
          weekEnd: '2026-10-26',
          status: 'draft',
          draftedAt: new Date(),
          ...fields,
        }),
      );
    expect(await refusal(add({ weekStart: '2026-10-12', weekEnd: '2026-10-19' }))).toBe(
      'plans_week',
    );
    for (const weekEnd of ['2026-10-22', '2026-10-30']) {
      expect(await refusal(add({ weekEnd }))).toBe('plans_week_length');
    }
    expect(await refusal(add({ status: 'published' }))).toBe('plans_published');
    expect(await refusal(add({ publishedAt: new Date() }))).toBe('plans_published');
    expect(await refusal(add({ status: 'final' as 'draft' }))).toBe('plans_status');
    expect(
      await refusal(add({ weekEnd: '2026-10-23', status: 'published', publishedAt: new Date() })),
    ).toBeUndefined();
  });

  it('keeps an occurrence once per task and date, closed only by a plan (ADR-0002 §2, ADR-0005 §5)', async () => {
    const p = await planned();
    expect(p.occurrence).toMatchObject({ status: 'open', closedByPlan: null });
    const add = (fields: Partial<typeof occurrences.$inferInsert>) =>
      inIt(p, (tx) =>
        tx.insert(occurrences).values({
          householdId: p.id,
          taskId: p.task.id,
          date: '2026-10-21',
          ...window,
          ...fields,
        }),
      );
    expect(await refusal(add({ date: '2026-10-14' }))).toBe('occurrences_task_date');
    expect(await refusal(add({ windowEnd: window.windowStart }))).toBe('occurrences_window');
    // Only extra work, stored as it is done, has no date (ADR-0002 §4).
    expect(await refusal(add({ date: null }))).toBe('occurrences_extra');
    expect(await refusal(add({ status: 'missed' }))).toBe('occurrences_closed');
    expect(await refusal(add({ status: 'away' }))).toBe('occurrences_closed');
    // Open, or done, with the plan that closes it if it is still open when that plan's week begins.
    expect(await refusal(add({ status: 'open', closedByPlan: p.plan.id }))).toBeUndefined();
    expect(
      await refusal(add({ date: '2026-11-11', status: 'done', closedByPlan: p.plan.id })),
    ).toBeUndefined();
    expect(await refusal(add({ status: 'late' as 'open' }))).toBe('occurrences_status');
    for (const status of ['missed', 'away'] as const) {
      const date = status === 'missed' ? '2026-10-28' : '2026-11-04';
      expect(await refusal(add({ date, status, closedByPlan: p.plan.id }))).toBeUndefined();
    }
  });

  it('gives an occurrence to a member with its cost and reason, or leaves it with a cause (ADR-0001 §7)', async () => {
    const p = await planned();
    const add = (fields: Partial<typeof assignments.$inferInsert>) =>
      inIt(p, (tx) =>
        tx.insert(assignments).values({
          householdId: p.id,
          planId: p.plan.id,
          occurrenceId: p.occurrence.id,
          ...window,
          ...fields,
        }),
      );
    const given = { memberId: p.member.id, cost: 30, reason: 'lowest relative load' } as const;
    for (const fields of [
      {},
      { memberId: p.member.id },
      { ...given, cost: null },
      { ...given, unassignedCause: 'nobody eligible' as const },
      { reason: 'bound' as const, unassignedCause: 'nobody eligible' as const },
    ]) {
      expect(await refusal(add(fields))).toBe('assignments_assigned');
    }
    expect(await refusal(add({ ...given, cost: -1 }))).toBe('assignments_cost');
    expect(await refusal(add({ ...given, reason: 'luck' as 'bound' }))).toBe('assignments_reason');
    expect(await refusal(add({ unassignedCause: 'busy' as 'nobody eligible' }))).toBe(
      'assignments_unassigned_cause',
    );
    expect(await refusal(add({ ...given, windowEnd: window.windowStart }))).toBe(
      'assignments_window',
    );
    expect(await refusal(add(given))).toBeUndefined();
    expect(await refusal(add({ unassignedCause: 'nobody eligible' }))).toBe(
      'assignments_plan_occurrence',
    );
  });

  it('go with their plan and household, and keep the tasks and members they refer to', async () => {
    const p = await planned();
    await inIt(p, (tx) =>
      tx.insert(assignments).values({
        householdId: p.id,
        planId: p.plan.id,
        occurrenceId: p.occurrence.id,
        ...window,
        memberId: p.member.id,
        cost: 30,
        reason: 'only eligible member',
      }),
    );
    expect(await refusal(inIt(p, (tx) => tx.delete(tasks)))).toBe('occurrences_task');
    expect(await refusal(inIt(p, (tx) => tx.delete(members)))).toBe('assignments_member');
    const afterPlan = await inIt(p, async (tx) => {
      await tx.delete(plans);
      return tx.select().from(assignments);
    });
    expect(afterPlan).toEqual([]);
    const left = await inIt(p, async (tx) => {
      await tx.delete(households);
      return {
        plans: await tx.select().from(plans),
        occurrences: await tx.select().from(occurrences),
      };
    });
    expect(left).toEqual({ plans: [], occurrences: [] });
  });
});

describe('comparisons (ADR-0003 §3a, ADR-0012 §5)', () => {
  const answeredAt = new Date('2026-10-08T08:00:00Z');
  /**
   * A household of its own with a member, Robin, and two tasks, Dishes and Ironing, and an answer
   * of Robin's that ironing is harder.
   */
  const answered = async () => {
    const id = newId();
    return inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      const [member] = await tx
        .insert(members)
        .values({ householdId: id, name: 'Robin', role: 'head' })
        .returning();
      const [schedule] = await tx
        .insert(schedules)
        .values({ householdId: id, rules: [{ rrule: 'FREQ=WEEKLY', start: '2026-10-08' }] })
        .returning();
      if (!member || !schedule) throw new Error('No member or schedule');
      const task = { householdId: id, scheduleId: schedule.id, duration: 30 } as const;
      const [dishes, ironing] = await tx
        .insert(tasks)
        .values(
          ['Dishes', 'Ironing'].map((name) => ({
            ...task,
            name,
            timing: 'flexible' as const,
            onMiss: 'roll over' as const,
          })),
        )
        .returning();
      if (!dishes || !ironing) throw new Error('No tasks');
      const [row] = await tx
        .insert(comparisons)
        .values({
          householdId: id,
          memberId: member.id,
          harderTaskId: ironing.id,
          easierTaskId: dishes.id,
          answeredAt,
        })
        .returning();
      if (!row) throw new Error('No answer');
      return { id, member: member.id, dishes: dishes.id, ironing: ironing.id, row };
    });
  };
  /** What is left of household `id`'s answers once `work` ran in it. */
  const leftAfter = (id: string, work: (tx: Transaction) => Promise<unknown>) =>
    inHousehold(db, id, async (tx) => {
      await work(tx);
      return tx.select().from(comparisons);
    });

  it('stores which task is harder for whom, and when', async () => {
    const { member, dishes, ironing, row } = await answered();
    expect(row).toEqual({
      id: expect.any(String) as unknown,
      householdId: row.householdId,
      memberId: member,
      harderTaskId: ironing,
      easierTaskId: dishes,
      answeredAt,
    });
  });

  it('compares two different tasks', async () => {
    const { id, member, ironing } = await answered();
    expect(
      await refusal(
        inHousehold(db, id, (tx) =>
          tx.insert(comparisons).values({
            householdId: id,
            memberId: member,
            harderTaskId: ironing,
            easierTaskId: ironing,
            answeredAt,
          }),
        ),
      ),
    ).toBe('comparisons_two_tasks');
  });

  it('go with the member’s profile, with either task and with the household', async () => {
    const byMember = await answered();
    expect(
      await leftAfter(byMember.id, (tx) =>
        tx.delete(members).where(eq(members.id, byMember.member)),
      ),
    ).toEqual([]);
    for (const task of ['dishes', 'ironing'] as const) {
      const byTask = await answered();
      expect(
        await leftAfter(byTask.id, (tx) => tx.delete(tasks).where(eq(tasks.id, byTask[task]))),
      ).toEqual([]);
    }
    const byHousehold = await answered();
    expect(await leftAfter(byHousehold.id, (tx) => tx.delete(households))).toEqual([]);
  });
});

describe('absences (ADR-0005 §2)', () => {
  /** A household with one member, Robin, and `days` as their absences. Returns its id. */
  const away = async (...days: { firstDay: string; lastDay: string }[]) => {
    const id = newId();
    await inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      const [robin] = await tx
        .insert(members)
        .values({ householdId: id, name: 'Robin', role: 'head' })
        .returning({ id: members.id });
      if (!robin) throw new Error('No member');
      for (const each of days) {
        await tx.insert(absences).values({ householdId: id, memberId: robin.id, ...each });
      }
    });
    return id;
  };
  const daysOf = (id: string) =>
    inHousehold(db, id, (tx) =>
      tx.select({ firstDay: absences.firstDay, lastDay: absences.lastDay }).from(absences),
    );

  it('are whole days, the last not before the first, both included', async () => {
    const id = await away(
      { firstDay: '2026-10-12', lastDay: '2026-10-16' },
      { firstDay: '2026-10-20', lastDay: '2026-10-20' },
    );
    expect(await daysOf(id)).toEqual([
      { firstDay: '2026-10-12', lastDay: '2026-10-16' },
      { firstDay: '2026-10-20', lastDay: '2026-10-20' },
    ]);
    expect(await refusal(away({ firstDay: '2026-10-16', lastDay: '2026-10-15' }))).toBe(
      'absences_days',
    );
  });

  it('store no reason, place or detail (ADR-0012 §2, ADR-0018 §3)', async () => {
    const { rows } = await db.execute<{ name: string }>(sql`
      select column_name as name from information_schema.columns
      where table_schema = 'public' and table_name = 'absences' order by ordinal_position`);
    expect(rows.map((r) => r.name)).toEqual([
      'id',
      'household_id',
      'member_id',
      'first_day',
      'last_day',
    ]);
  });

  it('go with their member’s profile, and with their household', async () => {
    const id = await away({ firstDay: '2026-10-12', lastDay: '2026-10-16' });
    await inHousehold(db, id, (tx) => tx.delete(members));
    expect(await daysOf(id)).toEqual([]);
    const other = await away({ firstDay: '2026-10-12', lastDay: '2026-10-16' });
    await inHousehold(db, other, (tx) => tx.delete(households));
    expect(await daysOf(other)).toEqual([]);
  });
});

describe('availability_patterns (ADR-0005 §2, clarification)', () => {
  type Row = Omit<typeof availabilityPatterns.$inferInsert, 'id' | 'householdId' | 'memberId'>;
  const times = { fromTime: '18:00', toTime: '18:00', firstDay: '2026-10-08' };
  const days: Row = { ...times, kind: 'days', days: [1, 5] };
  const week: Row = { ...times, kind: 'week', days: [5], toDay: 7 };
  const fortnight: Row = { ...times, kind: 'fortnight', days: [], start: '2026-10-09', toDay: 5 };

  /** A household with one member, Robin, and `rows` as their patterns. Returns its id. */
  const usually = async (...rows: Row[]) => {
    const id = newId();
    await inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      const [robin] = await tx
        .insert(members)
        .values({ householdId: id, name: 'Robin', role: 'head' })
        .returning({ id: members.id });
      if (!robin) throw new Error('No member');
      const own = { householdId: id, memberId: robin.id };
      for (const row of rows) await tx.insert(availabilityPatterns).values({ ...own, ...row });
    });
    return id;
  };
  const storedIn = (id: string) =>
    inHousehold(db, id, (tx) => tx.select().from(availabilityPatterns));

  it('have exactly what their shape needs', async () => {
    for (const row of [days, week, fortnight]) {
      expect(await storedIn(await usually(row))).toHaveLength(1);
    }
    const broken: Row[] = [
      { ...days, days: [] },
      { ...days, days: [0 as 7] },
      { ...days, toDay: 5 },
      { ...days, start: '2026-10-09' },
      { ...week, days: [5, 6] },
      { ...week, toDay: null },
      { ...week, toDay: 8 as 7 },
      { ...week, start: '2026-10-09' },
      { ...fortnight, start: null },
      { ...fortnight, toDay: null },
      { ...fortnight, days: [5] },
      { ...days, kind: 'month' as 'week' },
    ];
    for (const row of broken) {
      expect(await refusal(usually(row))).toBe('availability_patterns_shape');
    }
  });

  it('are one at a time, after those that ended', async () => {
    const ended = { ...days, lastDay: '2026-10-08' };
    expect(await storedIn(await usually(ended, ended, week))).toHaveLength(3);
    expect(await refusal(usually(days, week))).toBe('availability_patterns_current');
    expect(await refusal(usually({ ...days, lastDay: '2026-10-07' }))).toBe(
      'availability_patterns_dates',
    );
  });

  it('store no reason, place or name (ADR-0012 §2, ADR-0018 §3)', async () => {
    const { rows } = await db.execute<{ name: string }>(sql`
      select column_name as name from information_schema.columns
      where table_schema = 'public' and table_name = 'availability_patterns'
      order by ordinal_position`);
    expect(rows.map((r) => r.name)).toEqual([
      'id',
      'household_id',
      'member_id',
      'kind',
      'days',
      'start',
      'to_day',
      'from_time',
      'to_time',
      'first_day',
      'last_day',
    ]);
  });

  it('go with their member’s profile, and with their household', async () => {
    const id = await usually(week);
    await inHousehold(db, id, (tx) => tx.delete(members));
    expect(await storedIn(id)).toEqual([]);
    const other = await usually(week);
    await inHousehold(db, other, (tx) => tx.delete(households));
    expect(await storedIn(other)).toEqual([]);
  });
});

describe('unavailabilities (ADR-0005 §3)', () => {
  /** A household with one member, Robin, who can't from `startsAt` to `endsAt`. Returns its id. */
  const cannot = async (startsAt: string, endsAt: string) => {
    const id = newId();
    await inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      const [robin] = await tx
        .insert(members)
        .values({ householdId: id, name: 'Robin', role: 'head' })
        .returning({ id: members.id });
      if (!robin) throw new Error('No member');
      await tx.insert(unavailabilities).values({
        householdId: id,
        memberId: robin.id,
        startsAt: new Date(startsAt),
        endsAt: new Date(endsAt),
      });
    });
    return id;
  };
  const storedIn = (id: string) => inHousehold(db, id, (tx) => tx.select().from(unavailabilities));

  it('end after they start', async () => {
    const id = await cannot('2026-10-08T08:00:00Z', '2026-10-08T22:00:00Z');
    expect(await storedIn(id)).toHaveLength(1);
    expect(await refusal(cannot('2026-10-08T08:00:00Z', '2026-10-08T08:00:00Z'))).toBe(
      'unavailabilities_times',
    );
  });

  it('store no reason or detail (ADR-0012 §2, ADR-0018 §3)', async () => {
    const { rows } = await db.execute<{ name: string }>(sql`
      select column_name as name from information_schema.columns
      where table_schema = 'public' and table_name = 'unavailabilities' order by ordinal_position`);
    expect(rows.map((r) => r.name)).toEqual([
      'id',
      'household_id',
      'member_id',
      'starts_at',
      'ends_at',
    ]);
  });

  it('go with their member’s profile, and with their household', async () => {
    const id = await cannot('2026-10-08T08:00:00Z', '2026-10-08T22:00:00Z');
    await inHousehold(db, id, (tx) => tx.delete(members));
    expect(await storedIn(id)).toEqual([]);
    const other = await cannot('2026-10-08T08:00:00Z', '2026-10-08T22:00:00Z');
    await inHousehold(db, other, (tx) => tx.delete(households));
    expect(await storedIn(other)).toEqual([]);
  });
});

describe('away periods (ADR-0005 §5)', () => {
  /** A household with `days` as its periods away. Returns its id. */
  const awayTogether = async (...days: { firstDay: string; lastDay: string }[]) => {
    const id = newId();
    await inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      for (const each of days) await tx.insert(awayPeriods).values({ householdId: id, ...each });
    });
    return id;
  };

  it('are whole days, the last not before the first, both included, and go with the household', async () => {
    const id = await awayTogether({ firstDay: '2026-10-12', lastDay: '2026-10-12' });
    expect(
      await inHousehold(db, id, (tx) =>
        tx
          .select({ firstDay: awayPeriods.firstDay, lastDay: awayPeriods.lastDay })
          .from(awayPeriods),
      ),
    ).toEqual([{ firstDay: '2026-10-12', lastDay: '2026-10-12' }]);
    expect(await refusal(awayTogether({ firstDay: '2026-10-16', lastDay: '2026-10-15' }))).toBe(
      'away_periods_days',
    );
    await inHousehold(db, id, (tx) => tx.delete(households));
    expect(await inHousehold(db, id, (tx) => tx.select().from(awayPeriods))).toEqual([]);
  });
});

describe('accounts and sessions (ADR-0010)', () => {
  const addAccount = (fields: Partial<typeof accounts.$inferInsert> = {}) =>
    db
      .insert(accounts)
      .values({
        name: 'Robin',
        email: `robin-${String(++next)}@example.org`,
        culture: 'en-BE',
        ...fields,
      })
      .returning();

  it('stores no profile picture (ADR-0012 §1)', async () => {
    expect(await refusal(addAccount())).toBeUndefined();
    expect(await refusal(addAccount({ image: 'https://example.org/robin.png' }))).toBe(
      'accounts_no_image',
    );
  });

  it('keeps a culture: a language and a country (ADR-0008 §6)', async () => {
    for (const culture of ['nl-BE', 'en-IE', 'fil-PH']) {
      expect(await refusal(addAccount({ culture }))).toBeUndefined();
    }
    for (const culture of ['', 'nl', 'BE', 'nl-be', 'NL-BE', 'nl_BE', 'nl-BEL', 'nl-BE-x']) {
      expect(await refusal(addAccount({ culture }))).toBe('accounts_culture');
    }
    const without = db.$client.query('insert into auth.accounts (name, email) values ($1, $2)', [
      'Robin',
      `robin-${String(++next)}@example.org`,
    ]);
    await expect(without).rejects.toMatchObject({ code: '23502', column: 'culture' });
  });

  it('keeps the version of the terms accepted together with when (ADR-0012 §2)', async () => {
    const at = new Date('2026-10-08T08:00:00Z');
    expect(await refusal(addAccount())).toBeUndefined();
    expect(
      await refusal(addAccount({ termsVersion: '2026-10-01', termsAcceptedAt: at })),
    ).toBeUndefined();
    expect(await refusal(addAccount({ termsVersion: '2026-10-01' }))).toBe('accounts_terms');
    expect(await refusal(addAccount({ termsAcceptedAt: at }))).toBe('accounts_terms');
  });

  it('keeps a managed account unconfirmed, at an address without mail (ADR-0010 §7)', async () => {
    const managed = (fields: Partial<typeof accounts.$inferInsert> = {}) =>
      refusal(
        addAccount({
          managed: true,
          email: `${String(++next)}@managed.invalid`,
          birthDate: '2016-03-01',
          ...fields,
        }),
      );
    expect(await managed()).toBeUndefined();
    for (const fields of [
      { email: 'mia@example.org' },
      { emailVerified: true },
      { twoFactorEnabled: true },
    ]) {
      expect(await managed(fields)).toBe('accounts_managed');
    }
    // Once they are 18, it has no birth date any more.
    expect(await managed({ birthDate: null })).toBeUndefined();
    // One the child took over keeps the birth date.
    expect(await refusal(addAccount({ birthDate: '2010-03-01' }))).toBeUndefined();
  });

  it('keeps each guardian of a child’s account once, never the child (ADR-0010 §9)', async () => {
    const [[child], [guardian]] = [await addAccount(), await addAccount()];
    if (!child || !guardian) throw new Error('No accounts');
    const guard = (guardianId: string) =>
      refusal(db.insert(accountGuardians).values({ childId: child.id, guardianId }));
    expect(await guard(child.id)).toBe('account_guardians_other');
    expect(await guard(guardian.id)).toBeUndefined();
    expect(await guard(guardian.id)).toBe('account_guardians_child_id_guardian_id_pk');
  });

  it('keeps which guardian approved a device, not who signed in, until their account goes (ADR-0010 §4)', async () => {
    const [[child], [guardian]] = [await addAccount(), await addAccount()];
    if (!child || !guardian) throw new Error('No accounts');
    const record = (kind: 'sign-in' | 'device-approval') =>
      db.insert(securityRecords).values({
        ...{ kind, accountId: child.id, approvedBy: guardian.id },
        occurredAt: new Date('2026-10-08T08:00:00Z'),
        ipAddress: '192.0.2.1',
      });
    expect(await refusal(record('sign-in'))).toBe('security_records_approved_by');
    await record('device-approval');
    await db.delete(accounts).where(eq(accounts.id, guardian.id));
    expect(
      await db.select().from(securityRecords).where(eq(securityRecords.accountId, child.id)),
    ).toMatchObject([{ kind: 'device-approval', approvedBy: null }]);
  });

  it('needs no address for a device approval, only for a sign-in (ADR-0012 §2)', async () => {
    const [account] = await addAccount();
    if (!account) throw new Error('No account');
    const record = (kind: 'sign-in' | 'device-approval') =>
      db
        .insert(securityRecords)
        .values({ kind, accountId: account.id, occurredAt: new Date('2026-10-08T08:00:00Z') });
    expect(await refusal(record('sign-in'))).toBe('security_records_ip_address');
    expect(await refusal(record('device-approval'))).toBeUndefined();
  });

  it('keeps one account per e-mail address (ADR-0010 §1)', async () => {
    expect(await refusal(addAccount({ email: 'kim@example.org' }))).toBeUndefined();
    expect(await refusal(addAccount({ email: 'kim@example.org' }))).toBe('accounts_email_unique');
  });

  it('stores no address or user agent on a session (ADR-0012 §2, clarification)', async () => {
    const [account] = await addAccount();
    if (!account) throw new Error('No account');
    const session = (fields: Partial<typeof sessions.$inferInsert>) =>
      db.insert(sessions).values({
        token: `token-${String(++next)}`,
        userId: account.id,
        expiresAt: new Date('2026-11-07T00:00:00Z'),
        ...fields,
      });
    expect(await refusal(session({}))).toBeUndefined();
    expect(await refusal(session({ ipAddress: '' }))).toBe('sessions_no_ip_address');
    expect(await refusal(session({ ipAddress: '203.0.113.9' }))).toBe('sessions_no_ip_address');
    expect(await refusal(session({ browser: 'Firefox', system: 'Linux' }))).toBeUndefined();
    expect(await refusal(session({ userAgent: '' }))).toBe('sessions_no_user_agent');
    expect(await refusal(session({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }))).toBe(
      'sessions_no_user_agent',
    );
  });

  it('keeps two factors encrypted, one per account (ADR-0012 §4, ADR-0017 §7)', async () => {
    const [account] = await addAccount();
    if (!account) throw new Error('No account');
    const twoFactor = (fields: Partial<typeof twoFactors.$inferInsert>) =>
      db.insert(twoFactors).values({
        userId: account.id,
        secret: '$ba$1$0123abcd',
        backupCodes: '$ba$1$4567cdef',
        ...fields,
      });
    expect(await refusal(twoFactor({ secret: 'JBSWY3DPEHPK3PXP' }))).toBe(
      'two_factors_secret_encrypted',
    );
    expect(await refusal(twoFactor({ backupCodes: '["K3X9-APM7-QRT2-WZ4H"]' }))).toBe(
      'two_factors_backup_codes_encrypted',
    );
    expect(await refusal(twoFactor({}))).toBeUndefined();
    expect(await refusal(twoFactor({}))).toBe('two_factors_userId_unique');
    const [row] = await db.select().from(twoFactors).where(eq(twoFactors.userId, account.id));
    // Not set up until the first code was right.
    expect(row?.verified).toBe(false);
  });

  it('keeps one password per account (ADR-0010 §2)', async () => {
    const [account] = await addAccount();
    const [other] = await addAccount();
    if (!account || !other) throw new Error('No account');
    const password = (userId: string) =>
      db
        .insert(credentials)
        .values({ userId, accountId: userId, providerId: 'credential', password: 'a slow hash' });
    expect(await refusal(password(account.id))).toBeUndefined();
    expect(await refusal(password(account.id))).toBe('credentials_one_password');
    expect(await refusal(password(other.id))).toBeUndefined();
  });

  it('sends a sign-up’s e-mail to an address, and every other one to an account (ADR-0014 §7)', async () => {
    const [account] = await addAccount();
    if (!account) throw new Error('No account');
    const email = (fields: Omit<typeof accountEmails.$inferInsert, 'kind'>, kind = 'sign-up') =>
      db.insert(accountEmails).values({ kind: kind as 'sign-up', ...fields });
    expect(await refusal(email({ email: 'kim@example.org' }))).toBeUndefined();
    expect(await refusal(email({ accountId: account.id }, 'password-reset'))).toBeUndefined();
    expect(await refusal(email({}))).toBe('account_emails_recipient');
    expect(await refusal(email({ accountId: account.id }))).toBe('account_emails_recipient');
    expect(await refusal(email({ accountId: account.id, email: 'kim@example.org' }))).toBe(
      'account_emails_recipient',
    );
    expect(await refusal(email({ email: 'kim@example.org' }, 'password-reset'))).toBe(
      'account_emails_recipient',
    );
    expect(await refusal(email({ email: 'kim@example.org' }, 'newsletter'))).toBe(
      'account_emails_kind',
    );
    // Its page's language, which every other one takes from the account.
    const inDutch = { language: 'nl' };
    expect(await refusal(email({ email: 'kim@example.org', ...inDutch }))).toBeUndefined();
    expect(await refusal(email({ email: 'kim@example.org', language: 'Dutch' }))).toBe(
      'account_emails_language',
    );
    expect(await refusal(email({ accountId: account.id, ...inDutch }, 'password-reset'))).toBe(
      'account_emails_language',
    );
  });
});

describe('data_exports (ADR-0012 §6, clarification)', () => {
  it('holds one per account, downloaded only once it is built, and goes with the account', async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Robin', email: 'export@example.org', culture: 'en-BE' })
      .returning();
    if (!account) throw new Error('No account');
    const add = (fields: Partial<typeof dataExports.$inferInsert>) =>
      db
        .insert(dataExports)
        .values({ accountId: account.id, expiresAt: new Date('2026-10-09T08:00:00Z'), ...fields });
    expect(await refusal(add({ downloaded: true }))).toBe('data_exports_downloaded');
    expect(await refusal(add({}))).toBeUndefined();
    expect(await refusal(add({}))).toBe('data_exports_accountId_unique');
    await db.delete(accounts).where(eq(accounts.id, account.id));
    expect(await db.$count(dataExports, eq(dataExports.accountId, account.id))).toBe(0);
  });
});

describe('temporary_shares', () => {
  const addTemporaryShare = (
    fields: Pick<typeof temporaryShares.$inferInsert, 'firstDay' | 'lastDay' | 'percent'>,
  ) => {
    const id = newId();
    return inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      const [member] = await tx
        .insert(members)
        .values({ householdId: id, name: 'Sam', role: 'adult' })
        .returning({ id: members.id });
      if (!member) throw new Error('No member');
      await tx.insert(temporaryShares).values({ householdId: id, memberId: member.id, ...fields });
    });
  };

  it('covers at least a day, both included, at a share from none to a full one (ADR-0001 §4)', async () => {
    const week = { firstDay: '2026-10-12', lastDay: '2026-10-18' };
    expect(await refusal(addTemporaryShare({ ...week, percent: 0 }))).toBeUndefined();
    expect(
      await refusal(
        addTemporaryShare({ firstDay: '2026-10-12', lastDay: '2026-10-12', percent: 100 }),
      ),
    ).toBeUndefined();
    expect(
      await refusal(
        addTemporaryShare({ firstDay: '2026-10-12', lastDay: '2026-10-11', percent: 50 }),
      ),
    ).toBe('temporary_shares_days');
    expect(await refusal(addTemporaryShare({ ...week, percent: 101 }))).toBe(
      'temporary_shares_percent',
    );
    expect(await refusal(addTemporaryShare({ ...week, percent: -1 }))).toBe(
      'temporary_shares_percent',
    );
  });
});

describe('notifications (ADR-0014 §7)', () => {
  /** A household with a head, and a draft for the week of 12 October. */
  const notified = async () => {
    const id = newId();
    return inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      const [member] = await tx
        .insert(members)
        .values({ householdId: id, name: 'Robin', role: 'head' })
        .returning();
      if (!member) throw new Error('No member');
      await tx.insert(plans).values({
        householdId: id,
        weekStart: '2026-10-12',
        weekEnd: '2026-10-19',
        status: 'draft',
        draftedAt: new Date(),
      });
      return { id, member };
    });
  };
  const add = (
    { id, member }: Awaited<ReturnType<typeof notified>>,
    fields: Partial<typeof notifications.$inferInsert> = {},
  ) =>
    inHousehold(db, id, (tx) =>
      tx.insert(notifications).values({
        householdId: id,
        memberId: member.id,
        kind: 'plan.drafted',
        at: new Date(),
        week: '2026-10-12',
        ...fields,
      }),
    );

  it('names the week of a plan’s notification, a week the household has a plan for', async () => {
    const n = await notified();
    expect(await refusal(add(n))).toBeUndefined();
    expect(await refusal(add(n, { kind: 'plan.published' }))).toBeUndefined();
    expect(await refusal(add(n, { week: null }))).toBe('notifications_week');
    expect(await refusal(add(n, { week: '2026-10-19' }))).toBe('notifications_plan');
    expect(await refusal(add(n, { kind: 'plan.lost' as 'plan.drafted' }))).toBe(
      'notifications_kind',
    );
  });

  it('keeps what a change gave a member only for one that may give a task (ADR-0014 §5)', async () => {
    const n = await notified();
    const given = { [n.member.id]: 1 };
    expect(await refusal(add(n, { kind: 'plan.published', given }))).toBeUndefined();
    expect(await refusal(add(n, { kind: 'plan.drafted', given }))).toBe('notifications_given');
  });

  it('names the member of a notice that one is no longer in the household, kept in the app', async () => {
    const n = await notified();
    const ended = { kind: 'membership.ended' as const, week: null, subjectId: n.member.id };
    expect(await refusal(add(n, ended))).toBeUndefined();
    expect(await refusal(add(n, { ...ended, subjectId: null }))).toBeUndefined();
    expect(await refusal(add(n, { subjectId: n.member.id }))).toBe('notifications_subject_id');
    expect(await refusal(add(n, { ...ended, week: '2026-10-12' }))).toBe('notifications_week');
    // So does the end of a guardianship, named and kept in the app alike (ADR-0029).
    const guarded = { ...ended, kind: 'guardianship.ended' as const };
    expect(await refusal(add(n, guarded))).toBeUndefined();
    expect(await refusal(add(n, { ...guarded, pushAfter: new Date() }))).toBe(
      'notifications_in_app_only',
    );
    // That a child turned 18 names them too, and its push and e-mail may go (ADR-0014 §2).
    const grown = { ...ended, kind: 'member.came-of-age' as const, pushAfter: new Date() };
    expect(await refusal(add(n, { ...grown, emailAfter: new Date() }))).toBeUndefined();
    // Being named head is about no plan either, and its push and e-mail may go.
    const named = { kind: 'head.named' as const, week: null, pushAfter: new Date() };
    expect(await refusal(add(n, { ...named, emailAfter: new Date() }))).toBeUndefined();
    expect(await refusal(add(n, { ...named, week: '2026-10-12' }))).toBe('notifications_week');
    // Never pushed or e-mailed, so that leaving stays quiet (ADR-0018 §8).
    expect(await refusal(add(n, { ...ended, pushAfter: new Date() }))).toBe(
      'notifications_in_app_only',
    );
    expect(await refusal(add(n, { ...ended, emailAfter: new Date() }))).toBe(
      'notifications_in_app_only',
    );
    expect(await refusal(add(n, { ...ended, sameDayAfter: new Date() }))).toBe(
      'notifications_in_app_only',
    );
  });

  it('names the occurrences of a reminder or a daily overview, and of nothing else (ADR-0014 §4)', async () => {
    const n = await notified();
    const reminder = { kind: 'reminder.due' as const, week: null, pushAfter: new Date() };
    const reminded = [crypto.randomUUID()];
    expect(await refusal(add(n, { ...reminder, reminded }))).toBeUndefined();
    expect(await refusal(add(n, reminder))).toBe('notifications_reminded');
    // A daily overview has what it counts (ADR-0014 §2, clarification).
    const overview = { ...reminder, kind: 'daily.overview' as const };
    expect(await refusal(add(n, { ...overview, reminded }))).toBeUndefined();
    expect(await refusal(add(n, overview))).toBe('notifications_reminded');
    // And what can wait, which nothing else has (ADR-0046).
    const later = { count: 2, by: '2026-10-18', all: true, said: 'weekday' as const };
    expect(await refusal(add(n, { ...overview, reminded: [], later }))).toBeUndefined();
    expect(await refusal(add(n, { ...reminder, reminded, later }))).toBe('notifications_later');
    expect(await refusal(add(n, { reminded }))).toBe('notifications_reminded');
    expect(await refusal(add(n, { ...reminder, reminded, week: '2026-10-12' }))).toBe(
      'notifications_week',
    );
  });

  it('keeps a notice whose member’s profile goes, naming nobody then', async () => {
    const n = await notified();
    const [other] = await inHousehold(db, n.id, (tx) =>
      tx.insert(members).values({ householdId: n.id, name: 'Alex', role: 'adult' }).returning(),
    );
    if (!other) throw new Error('No member');
    await add(n, { kind: 'membership.ended', week: null, subjectId: other.id });
    const left = await inHousehold(db, n.id, async (tx) => {
      await tx.delete(members).where(eq(members.id, other.id));
      return tx.select({ subjectId: notifications.subjectId }).from(notifications);
    });
    expect(left).toEqual([{ subjectId: null }]);
  });

  it('go with their plan, their member’s profile and their household', async () => {
    for (const gone of [plans, members, households]) {
      const n = await notified();
      await add(n);
      const left = await inHousehold(db, n.id, async (tx) => {
        await tx.delete(gone);
        return tx.select().from(notifications);
      });
      expect(left).toEqual([]);
    }
  });
});

describe('notification_preferences (ADR-0014 §3, clarifications)', () => {
  type Preferences = Omit<typeof notificationPreferences.$inferInsert, 'accountId'>;
  const saved: Preferences = {
    channels: { 'plan.published': 'email', 'plan.drafted': 'app' },
    quietStart: '22:00',
    quietEnd: '07:00',
    emailFallback: false,
    version: 1,
  };
  const save = async (fields: Partial<Preferences>) => {
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Robin', email: `robin-${String(++next)}@example.org`, culture: 'en-BE' })
      .returning();
    if (!account) throw new Error('No account');
    await db.insert(notificationPreferences).values({ accountId: account.id, ...saved, ...fields });
    return account.id;
  };

  it('keeps a known choice for each category it names, and only those', async () => {
    expect(await refusal(save({}))).toBeUndefined();
    expect(await refusal(save({ channels: {} }))).toBeUndefined();
    expect(await refusal(save({ channels: { head: 'email' } }))).toBeUndefined();
    expect(await refusal(save({ channels: { reminders: 'app' } }))).toBeUndefined();
    expect(await refusal(save({ channels: { 'came-of-age': 'app' } }))).toBeUndefined();
    const unknown = { 'plan.lost': 'push' } as Preferences['channels'];
    expect(await refusal(save({ channels: unknown }))).toBe('notification_preferences_channels');
    const wrong = { 'plan.published': 'sms' } as unknown as Preferences['channels'];
    expect(await refusal(save({ channels: wrong }))).toBe('notification_preferences_channels');
    const list = ['push'] as unknown as Preferences['channels'];
    expect(await refusal(save({ channels: list }))).toBe('notification_preferences_channels');
  });

  it('keeps quiet hours whose start and end differ, across midnight too', async () => {
    expect(await refusal(save({ quietStart: '23:30', quietEnd: '00:15' }))).toBeUndefined();
    expect(await refusal(save({ quietStart: '07:30', quietEnd: '07:30' }))).toBe(
      'notification_preferences_quiet_hours',
    );
    expect(await refusal(save({ version: 0 }))).toBe('notification_preferences_version');
  });

  it('go with the account', async () => {
    const accountId = await save({});
    await db.delete(accounts).where(eq(accounts.id, accountId));
    const left = await db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.accountId, accountId));
    expect(left).toEqual([]);
  });
});

describe('push_subscriptions (ADR-0014 §7, clarification)', () => {
  /** An account signed in on a device, with a push subscription there. */
  const subscribed = async (endpoint = `https://fcm.googleapis.com/fcm/send/${String(++next)}`) => {
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Robin', email: `robin-${String(++next)}@example.org`, culture: 'en-BE' })
      .returning();
    if (!account) throw new Error('No account');
    const [session] = await db
      .insert(sessions)
      .values({
        userId: account.id,
        token: `token-${String(++next)}`,
        expiresAt: new Date('2026-11-08T08:00:00Z'),
      })
      .returning();
    if (!session) throw new Error('No session');
    await db.insert(pushSubscriptions).values({
      accountId: account.id,
      sessionId: session.id,
      endpoint,
      p256dh: 'the-browser-public-key',
      auth: 'the-browser-secret',
    });
    return { account, session };
  };
  const left = (accountId: string) =>
    db.select().from(pushSubscriptions).where(eq(pushSubscriptions.accountId, accountId));

  it('keeps one per endpoint, an https one', async () => {
    expect(await refusal(subscribed('https://fcm.googleapis.com/fcm/send/same'))).toBeUndefined();
    expect(await refusal(subscribed('https://fcm.googleapis.com/fcm/send/same'))).toBe(
      'push_subscriptions_endpoint_unique',
    );
    expect(await refusal(subscribed('http://fcm.googleapis.com/fcm/send/plain'))).toBe(
      'push_subscriptions_endpoint',
    );
  });

  it('goes when its session ends, so a device signed out gets no more pushes', async () => {
    const { account, session } = await subscribed();
    expect(await left(account.id)).toHaveLength(1);
    await db.delete(sessions).where(eq(sessions.id, session.id));
    expect(await left(account.id)).toEqual([]);
  });

  it('goes with the account', async () => {
    const { account } = await subscribed();
    await db.delete(accounts).where(eq(accounts.id, account.id));
    expect(await left(account.id)).toEqual([]);
  });
});

describe('areas (ADR-0001 §1, ADR-0007 §6)', () => {
  type NewArea = Omit<typeof areas.$inferInsert, 'householdId'>;
  /** Areas in a household of their own. */
  const addAreas = (...list: NewArea[]) => {
    const id = newId();
    return inHousehold(db, id, async (tx) => {
      await tx.insert(households).values(household(id));
      for (const area of list) await tx.insert(areas).values({ householdId: id, ...area });
    });
  };

  it('has a name of its own, or follows its catalogue area’s', async () => {
    expect(await refusal(addAreas({ name: 'Zolder' }))).toBeUndefined();
    expect(await refusal(addAreas({ name: null, template: 'kitchen' }))).toBeUndefined();
    expect(await refusal(addAreas({ name: 'Kookhoek', template: 'kitchen' }))).toBeUndefined();
    expect(await refusal(addAreas({ name: null }))).toBe('areas_name');
    expect(await refusal(addAreas({ name: '' }))).toBe('areas_name');
  });

  it('has each catalogue area once', async () => {
    expect(
      await refusal(
        addAreas({ name: null, template: 'kitchen' }, { name: null, template: 'kitchen' }),
      ),
    ).toBe('areas_household_template');
  });
});
