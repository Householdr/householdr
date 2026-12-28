import { formattingLocale } from '#lib/intl.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { newAccessKeys } from '#lib/server/access-keys.js';
import { childrenStay, mayChangeChild } from '#lib/server/children-on-device.js';
import { openRoutes } from '#lib/server/open-routes.js';
import { becomesOwnNoMore, becomesOwnOn } from '#lib/server/take-over.js';
import type { LayoutServerLoad } from './$types';

// Pages get the request's flags with their data, their language, and the locale to write values in:
// that language with the account's conventions (ADR-0008 §6). Components take what they need as
// props (ADR-0015 §3, CODE-21).
//
// `signOut` is whether the page ends with a button to sign out: every page that needs a session does
// (ADR-0010 §6, clarification), but for the one after an approval, which has its own beside the
// question whether this is your account. A child whose account is managed has it only on the
// security page, which says that a guardian then approves the device again; the page after an
// approval links to it (§7, clarification). A page that anyone may open isn't about the account
// signed in, such as a step of signing in.
export const load: LayoutServerLoad = async ({ cookies, locals, route }) => ({
  flags: locals.flags,
  language: getLocale(),
  locale: formattingLocale(getLocale(), locals.session?.culture ?? null),
  signOut:
    locals.session !== null &&
    (!locals.session.managed || route.id === '/security') &&
    route.id !== null &&
    route.id !== '/signed-in' &&
    !openRoutes.has(route.id),
  // Whether another child may go on here, on a device several use (ADR-0010 §7, clarification).
  mayChangeChild: mayChangeChild(locals),
  // Said beside that button to an adult who signed in on one, who should use it.
  childrenStay: childrenStay({ cookies, locals }),
  // The access keys this device hasn't shown yet, on every page that needs a session (ADR-0025 §2).
  newKeys: route.id !== null && !openRoutes.has(route.id) ? await newAccessKeys(locals) : [],
  // Said to a child on every page while they take their account over, and that it ended until they
  // have seen it (ADR-0043 §4), but on the security page, which has more about it.
  becomesOwnOn: route.id === '/security' ? null : await becomesOwnOn(locals),
  becomesOwnNoMore: route.id !== '/security' && (await becomesOwnNoMore(locals)),
});
