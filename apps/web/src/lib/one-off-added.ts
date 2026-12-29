import type { OneOffPlace } from '@householdr/application';
import { calendarDays } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/** Who has a one-off just added, or that a plan it comes in isn't published yet, in words. */
function whose(place: OneOffPlace, you: string) {
  if (place.in === 'none') return '';
  if (place.in === 'later') return m['tasks.one-off-later']();
  if (!place.member) return m['tasks.one-off-nobodys']();
  return place.member.id === you
    ? m['tasks.one-off-yours']()
    : m['tasks.one-off-theirs']({ member: place.member.name });
}

/**
 * What became of a one-off task just added (ADR-0006 §3), in words: when it can be done, its days as
 * `YYYY-MM-DD`, and who has it, unless the reader lives alone (ADR-0036 §2).
 */
export function oneOffAdded(
  { name, from, to, place }: { name: string; from: string; to: string; place: OneOffPlace },
  { you, alone, locale }: { you: string; alone: boolean; locale: string },
) {
  const added = m['tasks.one-off-added']({ name, days: calendarDays(from, to, locale) });
  return alone ? added : `${added} ${whose(place, you)}`.trimEnd();
}
