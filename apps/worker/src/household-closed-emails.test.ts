import {
  agreeToDeletion,
  createHousehold,
  membership,
  type HouseholdClosedEmail,
} from '@householdr/application';
import { recordingMailer, releasedFor, settableFlags } from '@householdr/application/testing';
import {
  addTestChildOfTheirOwn,
  createTestAccount,
  testSignInContext,
} from '@householdr/auth/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closedEmail } from './household-closed-emails';
import { workQueues } from './index';

// The e-mail that tells members their household closed, from the job to the mailer (ADR-0035), on a
// real database and queue (TEST-11), with invented households and addresses (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const origin = 'https://householdr.example.org';
const prepared: HouseholdClosedEmail = {
  to: 'noor@example.org',
  culture: 'en-BE',
  household: 'Ash Lane',
  deletionDay: '2026-10-22',
  restorable: true,
};

describe('closedEmail (ADR-0035)', () => {
  it('says that it has closed, until when they can download their data, and that a head can restore it', () => {
    const { to, subject, text } = closedEmail(prepared, origin);
    expect(to).toBe('noor@example.org');
    expect(subject).toBe('A household in Householdr has closed');
    expect(text).toBe(
      [
        '“Ash Lane” has closed. Nobody can open it any more, and it will be deleted on 22 October 2026, with everything in it.',
        'Until then, you can still download your data from it. You do that on your account’s page.',
        `Go to your account:\n${origin}/account`,
        'A head can still restore the household before that day. If that happens, you see it again when you sign in.',
      ].join('\n\n'),
    );
  });

  it('says nothing of restoring where nobody can', () => {
    const { text, html } = closedEmail({ ...prepared, restorable: false }, origin);
    expect(text).not.toContain('restore');
    expect(html).not.toContain('restore');
    expect(text.endsWith(`${origin}/account`)).toBe(true);
  });

  it('says the same in Dutch', () => {
    const inDutch = { ...prepared, culture: 'nl-BE' };
    const { subject, text, html } = closedEmail(inDutch, origin);
    expect(html).toContain('<html lang="nl">');
    expect(subject).toBe('Een huishouden in Householdr is gesloten');
    expect(text).toContain('“Ash Lane” is gesloten.');
    expect(text).toContain('Een hoofd kan het huishouden vóór die dag nog herstellen.');
    expect(closedEmail({ ...inDutch, restorable: false }, origin).text).not.toContain('herstellen');
  });

  it('writes the household’s name as plain text, cut to 50 characters (ADR-0017 §5)', () => {
    const name = `<b>Ash</b> ${'x'.repeat(60)}`;
    const { subject, text, html } = closedEmail({ ...prepared, household: name }, origin);
    expect(subject).not.toContain('Ash');
    expect(text).toContain(`“${name.slice(0, 49)}…” has closed.`);
    expect(html).toContain('&lt;b&gt;Ash&lt;/b&gt;');
  });
});

let next = 0;

/** Robin's household, with Mia and Sam, children with an account, and the addresses of theirs. */
const closedHousehold = async () => {
  const { auth, db, clock } = test.context;
  const email = `robin-${String(++next)}@example.org`;
  const account = await createTestAccount(auth, { email, password: 'correct horse' });
  const created = await createHousehold(
    {
      db,
      actor: { account, twoFactor: true },
      account: { id: account, managed: false, guardians: [] },
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  const [mia, sam] = [`mia-${householdId}@example.org`, `sam-${householdId}@example.org`];
  await addTestChildOfTheirOwn(auth, db, householdId, { name: 'Mia', email: mia });
  await addTestChildOfTheirOwn(auth, db, householdId, { name: 'Sam', email: sam });
  const member = await membership({ db, clock }, account, householdId);
  if (!member) throw new Error('Not a member');
  const robin = { ...member, twoFactor: true };
  return { householdId, robin, mia, sam };
};

describe('the job that tells a member (ADR-0035, ADR-0014 §7)', () => {
  it('sends each one e-mail, and tries again only the one that failed (CODE-3, CODE-19)', async () => {
    const { householdId, robin, mia, sam } = await closedHousehold();
    const { db, clock } = test.context;
    const tried: string[] = [];
    let down = true;
    const mailer = {
      send: ({ to }: { to: string }) => {
        tried.push(to);
        return to === mia && down
          ? Promise.reject(new Error('The server refused mia@example.org.'))
          : Promise.resolve();
      },
    };
    const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const context = { ...test.context, mailer, flags: settableFlags(), push: null, origin };
    const queue = await workQueues(context);
    try {
      const closing = { db, clock, queue, householdId, member: robin, recentSignIn: true };
      expect(await agreeToDeletion(closing, { step: 'start-closes' })).toMatchObject({
        closed: true,
      });
      await queue.drain('household-closed-email');
      expect(tried.toSorted()).toEqual([mia, sam]);
      const jobs = await queue.findJobs('household-closed-email');
      expect(jobs.map(({ state }) => state).sort()).toEqual(['completed', 'retry']);
      down = false;
      const failed = jobs.find(({ state }) => state === 'retry');
      if (!failed) throw new Error('No job to try again.');
      await queue.update({
        name: 'household-closed-email',
        options: { id: failed.id, startAfter: 0 },
      });
      await queue.drain('household-closed-email');
      expect(tried.toSorted()).toEqual([mia, mia, sam]);
      expect((await queue.findJobs('household-closed-email')).map(({ state }) => state)).toEqual([
        'completed',
        'completed',
      ]);
      // The job keeps no more than that it failed.
      expect(failed.output).toEqual({ name: 'JobFailed' });
    } finally {
      written.mockRestore();
      await queue.stop({ graceful: false });
    }
  }, 30_000);

  it.each([
    { on: 'another', subject: 'A household in Householdr has closed' },
    { on: 'theirs', subject: 'Een huishouden in Householdr is gesloten' },
  ])(
    'follows the household’s own flags, on for $on (ADR-0015 §3)',
    async ({ on, subject }) => {
      const { householdId, robin, mia } = await closedHousehold();
      const { db, clock } = test.context;
      await db.$client.query(`update auth.accounts set culture = 'nl-BE' where email = $1`, [mia]);
      const mailer = recordingMailer();
      const flags = releasedFor(on === 'theirs' ? householdId : on, 'choose-language');
      const queue = await workQueues({ ...test.context, mailer, flags, push: null, origin });
      try {
        const closing = { db, clock, queue, householdId, member: robin, recentSignIn: true };
        expect((await agreeToDeletion(closing, { step: 'start-closes' })).ok).toBe(true);
        await queue.drain('household-closed-email');
        const sent = mailer.sent.filter(({ to }) => to === mia);
        expect(sent.map((one) => one.subject)).toEqual([subject]);
      } finally {
        await queue.stop({ graceful: false });
      }
    },
    30_000,
  );
});
