import { languageFor, ownCalendar, type CalendarEntry } from '@householdr/application';
import { error } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import type { Locale } from '#lib/paraglide/runtime.js';
import { authContext } from '#lib/server/auth.js';
import { flagsOf } from '#lib/server/flags-of.js';
import { icalendar } from '#lib/server/icalendar.js';
import { nameOf, namesOf } from '#lib/template-names.js';
import type { RequestHandler } from './$types';

/** What an entry is called, and what more it says, in `locale` (ADR-0041 §1). */
function wordsOf(entry: CalendarEntry, locale: Locale): { summary: string; description?: string } {
  const name =
    entry.kind === 'week'
      ? m['own-calendar.week-tasks']({ count: entry.tasks.length }, { locale })
      : nameOf(entry.task, { locale });
  const { household } = entry;
  return {
    summary:
      household === null ? name : m['own-calendar.in-household']({ name, household }, { locale }),
    ...(entry.kind === 'week' && { description: namesOf(entry.tasks, { locale }).join('\n') }),
  };
}

// Someone's own tasks, for their calendar app, which can't sign in: the address is the key (ADR-0041).
export const GET: RequestHandler = async ({ locals, params }) => {
  if (!locals.flags['calendar-address']) error(404);
  const { db, clock } = await authContext();
  const flags = flagsOf(locals);
  const calendar = await ownCalendar({ db, clock, flags }, params.token);
  if (!calendar) error(404);
  // In their own language, which the app that asks doesn't say.
  const locale = languageFor(calendar.culture, flags);
  const events = calendar.entries.map((entry) => ({
    uid: `${entry.id}@householdr`,
    ...wordsOf(entry, locale),
    from: entry.kind === 'times' ? entry.start.toInstant() : entry.start,
    until: entry.kind === 'times' ? entry.end.toInstant() : entry.end,
  }));
  return new Response(icalendar('Householdr', events, clock.now()), {
    headers: { 'content-type': 'text/calendar; charset=utf-8' },
  });
};
