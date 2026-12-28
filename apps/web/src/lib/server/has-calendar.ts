import { calendarAddressOf } from '@householdr/auth';
import { authContext } from './auth';

/** Whether the calendar of whoever is signed in has a private address (ADR-0041). */
export async function hasCalendar({ flags, session }: App.Locals) {
  if (!flags['calendar-address'] || !session) return false;
  return Boolean((await calendarAddressOf(await authContext(), session))?.madeOn);
}
