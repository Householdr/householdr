import {
  accounts,
  comparisons,
  feedback,
  ledgerEntries,
  completions,
  members,
  parentalConsents,
  securityRecords,
  sessions,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { followTemplate, managedTestAccount } from '../testing';
import { accountExport } from './export-account';
import { guardianExport } from './guardian-export';

// The file about a child's managed account for a guardian (ADR-0012 §3, §6, clarification), on a real
// database (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The household's clock reads Thursday 8 October 2026, 10:00 in Brussels.
const thisWeek = '2026-10-05';
const at = new Date('2026-10-08T07:13:21Z');

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ id: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.id) throw new Error('No account');
  return row.id;
};

/**
 * Ash Lane, where Mia, whose managed account Robin guards, did the dishes, said how that was, compared
 * two tasks and signed in; and a household Mia is in without Robin.
 */
async function miasFile() {
  const h = await plannedHousehold(db, { started: thisWeek, startedNow: true });
  const { householdId } = h;
  const dishes = await h.task('Dishes', 20, 'daily', '2026-10-08');
  const bins = await h.task('Bins', 5, 'weekly', '2026-10-08');
  const robin = await accountOf(h, h.robin);
  const mia = await managedTestAccount(db, { guardians: [robin] });
  await h.inIt((tx) =>
    tx
      .update(members)
      .set({ accountId: mia, name: 'Mia', role: 'child', birthDate: '2014-03-02' })
      .where(eq(members.id, h.alex)),
  );
  await h.share(h.robin, 0);
  await h.share(h.alex, 100);
  await draftPlan(h.head, { week: thisWeek });
  const plan = await h.plan(thisWeek);
  const shared = await publishPlan(h.head, { week: thisWeek, version: plan?.version });
  const first = plan?.rows.find(({ task }) => task === 'Dishes');
  if (!shared.ok || !first) throw new Error('Not published');
  const actor = {
    ...h.head,
    member: { id: h.alex, role: 'child', hasAccount: true, twoFactor: false },
  };
  expect(
    await completeOccurrence(actor as typeof h.head, {
      id: crypto.randomUUID(),
      occurrence: first.occurrence,
      doneBy: [h.alex],
    }),
  ).toMatchObject({ ok: true });
  await h.inIt(async (tx) => {
    const [done] = await tx.select({ id: completions.id }).from(completions);
    await tx.insert(feedback).values({
      ...{ householdId, memberId: h.alex, completionId: done?.id ?? '' },
      ...{ answer: 'harder', estimate: 1, answeredAt: at },
    });
    // Shown in whole points, as every member sees it (ADR-0002 §6, clarification).
    await tx.insert(ledgerEntries).values({
      ...{ householdId, memberId: h.alex, kind: 'settlement', week: thisWeek, change: -20.4, at },
    });
    await tx.insert(parentalConsents).values({
      ...{ householdId, memberId: h.alex, childAccountId: mia, givenBy: robin },
      ...{ givenAt: at, text: 'I agree.', language: 'en' },
    });
    await tx.insert(comparisons).values({
      ...{ householdId, memberId: h.alex, answeredAt: at },
      ...{ harderTaskId: dishes, easierTaskId: bins },
    });
  });
  const device = { browser: 'Safari', system: 'iPadOS' };
  await db.insert(sessions).values({
    ...{ ...device, userId: mia, token: `secret-${mia}`, approved: true },
    ...{ createdAt: at, updatedAt: at, expiresAt: new Date('2026-11-08T07:13:21Z') },
  });
  await db.insert(securityRecords).values([
    { ...device, accountId: mia, occurredAt: at, ipAddress: '192.0.2.1' },
    { ...device, accountId: mia, occurredAt: at, kind: 'device-approval', approvedBy: robin },
  ]);
  const other = await plannedHousehold(db);
  await other.inIt((tx) =>
    tx.insert(members).values({
      ...{ householdId: other.householdId, name: 'Mia elsewhere', role: 'child' },
      ...{ birthDate: '2014-03-02', accountId: mia },
    }),
  );
  const context = { db, clock: h.clock, templateName: (key: string) => `The ${key}` };
  return { h, dishes, robin, mia, context };
}

const read = (file: object | null) => JSON.parse(JSON.stringify(file)) as Record<string, unknown>;

describe('the file about a child for a guardian (ADR-0012 §3, §6)', () => {
  it('holds only what a guardian may see, and nothing else that the child’s own file has', async () => {
    const { robin, mia, context } = await miasFile();
    const file = read(await guardianExport(context, mia, robin));
    const day = '2026-10-08';
    expect(file).toEqual({
      madeAt: expect.any(String) as string,
      account: {
        name: 'Mia',
        managed: true,
        birthDate: '2014-03-02',
        createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) as string,
      },
      signIn: {
        passkeys: [
          {
            browser: null,
            system: null,
            addedAt: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) as string,
          },
        ],
      },
      sessions: [
        { browser: 'Safari', system: 'iPadOS', startedAt: day, approvedOnOtherDevice: true },
      ],
      signIns: [{ browser: 'Safari', system: 'iPadOS', at: day }],
      deviceApprovals: [{ browser: 'Safari', system: 'iPadOS', at: day, approvedBy: 'robin' }],
      households: [
        {
          name: 'Ash Lane',
          consentsForMe: [
            { givenOn: day, givenBy: { name: 'Robin' }, text: 'I agree.', language: 'en' },
          ],
          memberships: [
            {
              name: 'Mia',
              role: 'child',
              birthDate: '2014-03-02',
              joinedOn: expect.any(String) as string,
              leftOn: null,
              share: { percent: 100, changes: expect.any(Array) as unknown[], temporary: [] },
              patterns: [],
              absences: [],
              unavailable: [],
              assignments: expect.any(Array) as unknown[],
              completions: [
                {
                  task: 'Dishes',
                  date: day,
                  at: day,
                  loggedBy: { me: true },
                  doneBy: [{ me: true }],
                  waitsForApproval: false,
                },
              ],
              ledger: [{ kind: 'settlement', week: thisWeek, points: -20, postedAt: day }],
              activity: expect.any(Array) as unknown[],
            },
          ],
        },
      ],
    });
    const [household] = file.households as { memberships: { assignments: object[] }[] }[];
    const [assignment] = household?.memberships[0]?.assignments ?? [];
    expect(Object.keys(assignment ?? {}).sort()).toEqual(
      ['date', 'from', 'plan', 'reason', 'task', 'until', 'week'].sort(),
    );
    // While the child's own has each of what is left out.
    const own = read(await accountExport(context, mia));
    const words = JSON.stringify(own);
    for (const left of [
      'burdens',
      'harder',
      '"points":20',
      '192.0.2.1',
      '07:13:21',
      'Mia elsewhere',
    ]) {
      expect(words, left).toContain(left);
      expect(JSON.stringify(file), left).not.toContain(left);
    }
    expect(JSON.stringify(file)).not.toContain('@');
  });

  it('names catalogue tasks as the guardian reads them, not the child (ADR-0016 §6)', async () => {
    const { h, dishes, robin, mia, context } = await miasFile();
    await db.update(accounts).set({ culture: 'nl-BE' }).where(eq(accounts.id, robin));
    await followTemplate({ db, householdId: h.householdId }, dishes, 'wash-up');
    const templateName = (key: string, culture: string) => `The ${key} (${culture})`;
    const file = await guardianExport({ ...context, templateName }, mia, robin);
    const text = JSON.stringify(file);
    expect(text).toContain('(nl-BE)');
    expect(text).not.toContain('(en-BE)');
  });

  it('has no household the guardian isn’t in any more, or never was', async () => {
    const { h, robin, mia, context } = await miasFile();
    await h.inIt((tx) =>
      tx.update(members).set({ accountId: null, hadAccount: true }).where(eq(members.id, h.robin)),
    );
    expect(await guardianExport(context, mia, robin)).toMatchObject({
      account: { name: 'Mia' },
      households: [],
    });
  });

  it('is nothing for an account that is gone', async () => {
    const { robin, mia, context } = await miasFile();
    await db.delete(accounts).where(eq(accounts.id, mia));
    expect(await guardianExport(context, mia, robin)).toBeNull();
  });
});
