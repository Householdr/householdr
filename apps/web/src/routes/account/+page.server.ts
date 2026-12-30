import {
  accountDetailsOf,
  askDataExport,
  changeAccountName,
  dataExportOf,
  formerHouseholdsOf,
  keptTaskDays,
} from '@householdr/application';
import { calendarAddressOf, keepTasksHere, signedInRecently } from '@householdr/auth';
import { partsOf } from '@householdr/domain';
import { error, fail, redirect } from '@sveltejs/kit';
import { accessibilityStatement } from '#lib/server/accessibility-statement.js';
import { sharedByChildren, tasksHere } from '#lib/server/kept-tasks.js';
import { ownAccount } from '#lib/server/own-account.js';
import { privacyPolicy } from '#lib/server/privacy-policy.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import { linksToStarting } from '#lib/server/starting-household.js';
import { keepTheme, themeOf } from '#lib/server/theme.js';
import { themeFrom } from '#lib/theme.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * Who is signed in, with whether that is recent, which asking for a copy of the account's data and
 * downloading it need (ADR-0010 §6, clarification).
 */
async function exportContext(locals: App.Locals) {
  const context = await ownAccount(locals);
  return { ...context, recentSignIn: await signedInRecently(context, context.session) };
}

/** Where the copy of the account's data stands; null for a managed account (ADR-0012 §6). */
async function dataExport(locals: App.Locals) {
  const found = await dataExportOf(await exportContext(locals));
  if (!found.ok) return null;
  return { state: found.state, confirm: found.confirm };
}

/** Since when their own calendar has an address; null for a child, or while it is off (ADR-0041). */
async function calendar(locals: App.Locals) {
  if (!locals.flags['calendar-address']) return null;
  const context = await ownAccount(locals);
  const found = await calendarAddressOf(context, context.session);
  return found && { madeOn: found.madeOn?.toString() ?? null };
}

/** How many households the account has left. */
async function formerHouseholds(locals: App.Locals) {
  const found = await formerHouseholdsOf(await ownAccount(locals));
  if (!found.ok) error(403);
  return found.households.length;
}

export const load = (async ({ cookies, locals, url }) => {
  const context = await ownAccount(locals);
  const result = await accountDetailsOf(context);
  if (!result.ok) error(403);
  const { culture, ...details } = result.details;
  return {
    details,
    nameSaved: url.searchParams.get('name') === 'saved',
    // Their language and country, behind its flag (ADR-0016 §2, CODE-20).
    culture: locals.flags['choose-language'] ? partsOf(culture) : null,
    // Light or dark on this browser (ADR-0011 §3).
    theme: themeOf(cookies),
    themeSaved: url.searchParams.get('theme') === 'saved',
    // Whether this browser keeps their tasks, and whether it can (ADR-0050 §1).
    keepsTasks: tasksHere({ cookies, locals })?.keeps ?? null,
    tasksDevice: { shared: sharedByChildren({ cookies, locals }), days: keptTaskDays },
    tasksSaved: url.searchParams.get('tasks') === 'saved',
    waitDays: await recoveryWaitDays(locals),
    dataExport: await dataExport(locals),
    // Back from asking for a copy or downloading it, which didn't go through.
    dataOpen: url.searchParams.has('data'),
    calendar: await calendar(locals),
    formerHouseholds: await formerHouseholds(locals),
    // Behind onboarding's flag, as the page it leads to (CODE-20).
    mayStart: locals.flags.onboarding && (await linksToStarting(context.account)),
    privacy: privacyPolicy(),
    accessibility: accessibilityStatement(),
  };
}) satisfies PageServerLoad;

export const actions = {
  // Corrects the name from the version the form was loaded with (ADR-0019 §5). Its page comes anew, with
  // that name in the bar too.
  name: async ({ locals, request }) => {
    const context = await ownAccount(locals);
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
  // Chooses light, dark or the device's own setting for this browser (ADR-0011 §3). Its page comes
  // anew, in that theme.
  theme: async ({ cookies, locals, request }) => {
    await ownAccount(locals);
    const theme = themeFrom((await request.formData()).get('theme'));
    if (!theme) error(400);
    keepTheme(cookies, theme);
    redirect(303, '/account?theme=saved');
  },
  // Has this browser keep their own tasks, or not any more (ADR-0050 §1).
  keepTasks: async ({ cookies, locals, request }) => {
    const context = await ownAccount(locals);
    if (!locals.flags['offline-tasks']) error(404);
    const keep = (await request.formData()).get('keep') === 'on';
    if (keep && sharedByChildren({ cookies, locals })) error(403);
    await keepTasksHere(context, context.session, keep);
    redirect(303, '/account?tasks=saved');
  },
  // Asks for a copy of the account's data (ADR-0012 §6), which the page then shows is being made.
  export: async ({ locals }) => {
    const context = await exportContext(locals);
    const result = await askDataExport(context);
    if (!result.ok && result.error === 'not-allowed') error(403);
    // An old sign-in: the page asks to confirm it is them first (ADR-0010 §6, clarification).
    if (!result.ok && result.error === 'not-recent') redirect(303, '/account?data');
    // After a recovery with a code, the page says from when it works (ADR-0030 §2).
    if (!result.ok && result.error === 'recovery-wait') redirect(303, '/account?data');
    if (!result.ok && result.error === 'later') return fail(429, { exportLater: true });
    // Asked for, now or on another device a moment ago: the page shows that one.
    return { exportLater: false };
  },
} satisfies Actions;
