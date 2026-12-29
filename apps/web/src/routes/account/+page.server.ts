import {
  accountDetailsOf,
  askDataExport,
  changeAccountName,
  changeCulture,
  changeShownAs,
  dataExportOf,
  formerHouseholdsOf,
} from '@householdr/application';
import {
  calendarAddressOf,
  endCalendarAddress,
  makeCalendarAddress,
  signedInRecently,
} from '@householdr/auth';
import { partsOf } from '@householdr/domain';
import { error, fail, redirect } from '@sveltejs/kit';
import { accessibilityStatement } from '#lib/server/accessibility-statement.js';
import { authContext } from '#lib/server/auth.js';
import { languageCookie, languageFrom } from '#lib/server/language.js';
import { privacyPolicy } from '#lib/server/privacy-policy.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import { linksToStarting } from '#lib/server/starting-household.js';
import { keepTheme, themeOf } from '#lib/server/theme.js';
import { themeFrom } from '#lib/theme.js';
import type { Actions, PageServerLoad } from './$types';

/** The account's own page (ADR-0012 §6), for whoever is signed in. */
async function accountContext(locals: App.Locals) {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const { db, clock, queue, counterKey } = await authContext();
  return { db, clock, queue, counterKey, account: locals.session.accountId };
}

/**
 * The same, with whether the sign-in is recent, which asking for a copy of the account's data and
 * downloading it need (ADR-0010 §6, clarification).
 */
async function exportContext(locals: App.Locals) {
  const context = await accountContext(locals);
  if (!locals.session) redirect(303, '/sign-in');
  return { ...context, recentSignIn: await signedInRecently(context, locals.session) };
}

/** Where the copy of the account's data stands; null for a managed account (ADR-0012 §6). */
async function dataExport(locals: App.Locals) {
  const found = await dataExportOf(await exportContext(locals));
  if (!found.ok) return null;
  return { state: found.state, confirm: found.confirm };
}

/** Who is signed in, for the address of their own calendar, behind its flag (ADR-0041). */
async function calendarContext(locals: App.Locals) {
  if (!locals.flags['calendar-address']) error(404);
  const context = await accountContext(locals);
  if (!locals.session) redirect(303, '/sign-in');
  return { context, session: locals.session };
}

/** Where the address of their own calendar stands; null for a child, or while it is off. */
async function calendar(locals: App.Locals) {
  if (!locals.flags['calendar-address']) return null;
  const { context, session } = await calendarContext(locals);
  const found = await calendarAddressOf(context, session);
  return found && { madeOn: found.madeOn?.toString() ?? null, confirm: found.confirm };
}

/** The households the account has left. */
async function formerHouseholds(locals: App.Locals) {
  const found = await formerHouseholdsOf(await accountContext(locals));
  if (!found.ok) error(403);
  return found.households;
}

export const load = (async ({ cookies, locals, url }) => {
  const context = await accountContext(locals);
  const result = await accountDetailsOf(context);
  if (!result.ok) error(403);
  const { culture, ...details } = result.details;
  return {
    details,
    nameSaved: url.searchParams.get('name') === 'saved',
    // Their language and country, behind its flag (ADR-0016 §2, CODE-20).
    culture: locals.flags['choose-language'] ? partsOf(culture) : null,
    cultureSaved: url.searchParams.get('language') === 'saved',
    // Light or dark on this browser (ADR-0011 §3).
    theme: themeOf(cookies),
    themeSaved: url.searchParams.get('theme') === 'saved',
    waitDays: await recoveryWaitDays(locals),
    dataExport: await dataExport(locals),
    calendar: await calendar(locals),
    formerHouseholds: await formerHouseholds(locals),
    // Behind onboarding's flag, as the page it leads to (CODE-20).
    mayStart: locals.flags.onboarding && (await linksToStarting(context.account)),
    privacy: privacyPolicy(),
    accessibility: accessibilityStatement(),
  };
}) satisfies PageServerLoad;

/** A field as sent, if it was. */
const sent = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : undefined);

export const actions = {
  // Corrects the name from the version the form was loaded with (ADR-0019 §5). Its page comes anew, with
  // that name in the bar too.
  name: async ({ locals, request }) => {
    const context = await accountContext(locals);
    const form = await request.formData();
    const name = form.get('name');
    const values = {
      name: typeof name === 'string' ? name : '',
      version: Number(form.get('version')),
    };
    const result = await changeAccountName(context, values);
    if (result.ok) redirect(303, '/account?name=saved');
    if (result.error === 'not-allowed') error(403);
    // What was typed stays in the form (UI-10).
    if (result.error === 'invalid') return fail(400, { values, invalid: true });
    // The name typed stays, at the current version, so saving again keeps it (ADR-0019 §5).
    return fail(409, {
      values: { ...values, version: result.current.version },
      conflict: result.current.name,
    });
  },
  // Chooses the language and country (ADR-0016 §2), from the version the form was loaded with. Its
  // page comes anew, in that language.
  culture: async ({ cookies, locals, request }) => {
    if (!locals.flags['choose-language']) error(404);
    const context = await accountContext(locals);
    const form = await request.formData();
    const language = sent(form.get('language'));
    const chosen = { language, country: sent(form.get('country')) };
    const result = await changeCulture(context, {
      ...chosen,
      version: Number(form.get('version')),
    });
    if (result.ok) {
      // This browser keeps it for after signing out.
      const kept = languageFrom(language);
      if (kept) cookies.set(languageCookie.name, kept, languageCookie.options);
      redirect(303, '/account?language=saved');
    }
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') return fail(400, { culture: { ...chosen, now: null } });
    // What they chose stays chosen, at the version the page loads now (ADR-0019 §5).
    return fail(409, { culture: { ...chosen, now: partsOf(result.current.culture) } });
  },
  // Chooses light, dark or the device's own setting for this browser (ADR-0011 §3). Its page comes
  // anew, in that theme.
  theme: async ({ cookies, locals, request }) => {
    await accountContext(locals);
    const theme = themeFrom((await request.formData()).get('theme'));
    if (!theme) error(400);
    keepTheme(cookies, theme);
    redirect(303, '/account?theme=saved');
  },
  // Asks for a copy of the account's data (ADR-0012 §6), which the page then shows is being made.
  export: async ({ locals }) => {
    const context = await exportContext(locals);
    const result = await askDataExport(context);
    if (!result.ok && result.error === 'not-allowed') error(403);
    // An old sign-in: the page asks to confirm it is them first (ADR-0010 §6, clarification).
    if (!result.ok && result.error === 'not-recent') redirect(303, '/account');
    // After a recovery with a code, the page says from when it works (ADR-0030 §2).
    if (!result.ok && result.error === 'recovery-wait') redirect(303, '/account');
    if (!result.ok && result.error === 'later') return fail(429, { exportLater: true });
    // Asked for, now or on another device a moment ago: the page shows that one.
    return { exportLater: false };
  },
  // Makes an address for their own calendar, which the page shows this once (ADR-0041 §2).
  makeCalendar: async ({ locals, url }) => {
    const { context, session } = await calendarContext(locals);
    const result = await makeCalendarAddress(context, session);
    if (result.ok) {
      return { calendar: { address: new URL(`/calendar/${result.token}.ics`, url.origin).href } };
    }
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'later') return fail(429, { calendar: { later: true } });
    // An old sign-in, or a wait after a recovery: the page says which (ADR-0030 §2).
    redirect(303, '/account');
  },
  endCalendar: async ({ locals }) => {
    const { context, session } = await calendarContext(locals);
    await endCalendarAddress(context, session);
    return { calendar: { ended: true } };
  },
  // Changes how a household the account has left shows the person (ADR-0018 §2, clarifications).
  shown: async ({ locals, request }) => {
    const context = await accountContext(locals);
    const form = await request.formData();
    const member = sent(form.get('member')) ?? null;
    const shownAs = sent(form.get('shownAs')) ?? null;
    const result = await changeShownAs(context, {
      ...{ household: sent(form.get('household')), member, shownAs },
      version: Number(form.get('version')),
    });
    if (result.ok) return { shown: { member, shownAs, problem: null, now: null } };
    if (result.error === 'not-allowed') error(403);
    // The choice stays chosen, at the version the page loads now (UI-10, ADR-0019 §5).
    const status = { invalid: 400, 'not-found': 404, conflict: 409 }[result.error];
    const now = result.error === 'conflict' ? result.current.shownAs : null;
    return fail(status, { shown: { member, shownAs, problem: result.error, now } });
  },
} satisfies Actions;
