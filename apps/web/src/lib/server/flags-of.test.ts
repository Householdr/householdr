import type { Flags } from '@householdr/application';
import { describe, expect, it, vi } from 'vitest';
import { actions as accountDelete } from '../../routes/account/delete/+page.server';
import { GET as calendar } from '../../routes/calendar/[token].ics/+server';
import { actions as approvals } from '../../routes/households/[household]/approvals/+page.server';
import { actions as availability } from '../../routes/households/[household]/availability/+page.server';
import { actions as leave } from '../../routes/households/[household]/leave/+page.server';
import { actions as profileDelete } from '../../routes/households/[household]/members/[member]/delete/+page.server';
import { actions as remove } from '../../routes/households/[household]/members/[member]/remove/+page.server';
import { actions as plan } from '../../routes/households/[household]/plan/+page.server';
import { actions as start } from '../../routes/households/[household]/start/+page.server';

// Each route whose use case goes by the days of a plan's tasks passes on the request's flags
// (ADR-0038, CODE-20, TEST-13): a use case without them takes each at its safe default.

/** Stops a route where it calls its use case, with the context it gave it. */
class Called extends Error {
  constructor(readonly context: { flags?: Flags }) {
    super('Called.');
  }
}

vi.mock('@householdr/application', async (original) => {
  const stop = (context: { flags?: Flags }) => {
    throw new Called(context);
  };
  return {
    ...(await original<object>()),
    draftPlan: stop,
    startHousehold: stop,
    reportUnavailable: stop,
    completeOccurrence: stop,
    undoCompletion: stop,
    leaveHousehold: stop,
    removeMember: stop,
    deleteProfile: stop,
    deleteAccount: stop,
    ownCalendar: stop,
  };
});
vi.mock('@householdr/auth', async (original) => ({
  ...(await original<object>()),
  signedInRecently: () => Promise.resolve(true),
}));
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve({}) }));

const routes: [string, (event: never) => Promise<unknown>][] = [
  ['drafting a plan again', plan.redraft],
  ['starting', start.default],
  ['“I can’t today”', availability.unavailable],
  ['doing a task', plan.complete],
  ['doing a task for others', plan.completeBy],
  ['taking it back', plan.undo],
  ['saying it wasn’t done', approvals.notDone],
  ['leaving', leave.default],
  ['removing a member', remove.default],
  ['deleting a profile', profileDelete.default],
  ['deleting an account', accountDelete.default],
  ['a calendar', async (event) => calendar(event)],
];

describe('the request’s flags', () => {
  it.each(routes)('reach %s', async (_, action) => {
    const event = {
      locals: {
        flags: {
          'sign-in': true,
          'calendar-address': true,
          'child-approval': true,
          'tasks-own-days': true,
        },
        session: { id: 'session', accountId: 'account' },
        membership: { householdId: 'household', member: { id: 'member' } },
      },
      params: { household: 'household', member: 'member' },
      request: new Request('http://localhost', { method: 'POST', body: new FormData() }),
    };
    const called: unknown = await action(event as never).catch((error: unknown) => error);
    if (!(called instanceof Called)) throw new Error('No use case was called.');
    expect(called.context.flags?.isOn('tasks-own-days')).toBe(true);
    expect(called.context.flags?.isOn('sign-in')).toBe(true);
  });
});
