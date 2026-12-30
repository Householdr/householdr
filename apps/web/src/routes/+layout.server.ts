import { offeredLanguages } from '@householdr/application';
import { formattingLocale } from '#lib/intl.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { newAccessKeys } from '#lib/server/access-keys.js';
import { childrenStay, mayChangeChild } from '#lib/server/children-on-device.js';
import { flagsOf } from '#lib/server/flags-of.js';
import { openPage, openRoutes } from '#lib/server/open-routes.js';
import { becomesOwn, becomesOwnNoMore } from '#lib/server/take-over.js';
import { tasksHere } from '#lib/server/kept-tasks.js';
import { trailFrom } from '#lib/server/trail-from.js';
import type { LayoutServerLoad } from './$types';

// A child without an account answers their first round on a head's device: nothing there leads to
// what is the head's, whose new access keys wait for the next page (ADR-0007 §4).
const handedOver = '/households/[household]/members/[member]/comparisons/play';

// Pages get the request's flags with their data, their language, and the locale to write values in:
// that language with the account's conventions (ADR-0008 §6). Components take what they need as
// props (ADR-0015 §3, CODE-21).
//
// `person` is whoever is signed in, for the menu in the top bar (ADR-0048 §2), on every page that needs
// a session. They sign out there, but for a child whose account is managed: that is only on the
// security page, which says that a guardian then approves the device again (ADR-0010 §7,
// clarification). The page after an approval has its own button beside the question whether this is
// your account, so no menu. A page that anyone may open isn't about the account signed in, such as a
// step of signing in. Signed out, someone chooses a language there; signed in, the account's goes first.
export const load: LayoutServerLoad = async ({ cookies, locals, route }) => ({
  flags: locals.flags,
  language: getLocale(),
  locale: formattingLocale(getLocale(), locals.session?.culture ?? null),
  person:
    locals.session !== null &&
    route.id !== null &&
    route.id !== '/signed-in' &&
    route.id !== handedOver &&
    // Where a child changes with another is open only to lead on to the sign-in page.
    (route.id === '/change-child' || !openRoutes.has(route.id))
      ? { name: locals.session.name, signsOut: !locals.session.managed }
      : null,
  handedOver: route.id === handedOver,
  trailFrom: await trailFrom(locals, route.id),
  // The page to come back to in another language, where one can be chosen.
  languageFrom:
    locals.flags['choose-language'] &&
    locals.session === null &&
    route.id !== null &&
    openRoutes.has(route.id)
      ? openPage(route.id)
      : null,
  // The languages it can be (ADR-0016 §1).
  languages: offeredLanguages(flagsOf(locals)),
  // Whether another child may go on here, on a device several use (ADR-0010 §7, clarification).
  mayChangeChild: mayChangeChild(locals),
  // Said beside that button to an adult who signed in on one, who should use it.
  childrenStay: childrenStay({ cookies, locals }),
  // Whether this browser keeps the tasks of whoever is signed in (ADR-0050).
  tasksHere: tasksHere({ cookies, locals }),
  // The access keys this device hasn't shown yet, on every page that needs a session (ADR-0025 §2).
  newKeys:
    route.id !== null && route.id !== handedOver && !openRoutes.has(route.id)
      ? await newAccessKeys(locals)
      : [],
  // Said to a child on every page while they take their account over, and that it ended until they
  // have seen it (ADR-0043 §4), but on the security page, which has more about it.
  becomesOwn: route.id === '/security' ? null : await becomesOwn(locals),
  becomesOwnNoMore: route.id !== '/security' && (await becomesOwnNoMore(locals)),
});
