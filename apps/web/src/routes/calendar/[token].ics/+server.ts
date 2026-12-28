import { ownCalendar, type CalendarEntry } from '@householdr/application';
import { error } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { authContext } from '#lib/server/auth.js';
import { flagsOf } from '#lib/server/flags-of.js';
import { icalendar } from '#lib/server/icalendar.js';
import { nameOf, namesOf } from '#lib/template-names.js';
import type { RequestHandler } from './$types';

/** What an entry is called, and what more it says (ADR-0041 §1). */
function wordsOf(entry: CalendarEntry): { summary: string; description?: string } {
  const name =
    entry.kind === 'week'
      ? m['own-calendar.week-tasks']({ count: entry.tasks.length })
      : nameOf(entry.task);
  const { household } = entry;
  return {
    summary: household === null ? name : m['own-calendar.in-household']({ name, household }),
    ...(entry.kind === 'week' && { description: namesOf(entry.tasks).join('\n') }),
  };
}

// Someone's own tasks, for their calendar app, which can't sign in: the address is the key (ADR-0041).
export const GET: RequestHandler = async ({ locals, params }) => {
  if (!locals.flags['calendar-address']) error(404);
  const { db, clock } = await authContext();
  const entries = await ownCalendar({ db, clock, flags: flagsOf(locals) }, params.token);
  if (!entries) error(404);
  const events = entries.map((entry) => ({
    uid: `${entry.id}@householdr`,
    ...wordsOf(entry),
    from: entry.kind === 'times' ? entry.start.toInstant() : entry.start,
    until: entry.kind === 'times' ? entry.end.toInstant() : entry.end,
  }));
  return new Response(icalendar('Householdr', events, clock.now()), {
    headers: { 'content-type': 'text/calendar; charset=utf-8' },
  });
};
