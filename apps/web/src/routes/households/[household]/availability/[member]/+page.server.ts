import { previewPattern, removePattern, setPattern, viewPattern } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import {
  patternData,
  patternInput,
  patternValues,
  timeHere,
  type PatternValues,
} from '#lib/home-pattern.js';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member opening the page, while it is released (CODE-20); the guard
 * has checked that they are one of its members (ADR-0017 §2).
 */
async function patternContext(locals: App.Locals) {
  if (!locals.membership || !locals.flags['availability-patterns']) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** The status for someone else's pattern, or one of nobody in the household. */
const status = (problem: 'not-found' | 'not-allowed') => (problem === 'not-found' ? 404 : 403);

/** When a member is usually here, for whoever may change it (ADR-0005 §2, ADR-0018 §3–§4). */
export const load = (async ({ locals, params }) => {
  const context = await patternContext(locals);
  const result = await viewPattern(context, { member: params.member });
  if (!result.ok) error(status(result.error));
  const { name, current, starts } = result;
  return {
    name,
    self: params.member === context.member.id,
    child: context.member.role === 'child',
    current: current && {
      id: current.id,
      pattern: patternData(current.pattern),
      next: current.next.map(timeHere),
    },
    values: patternValues(current?.pattern),
    starts: { from: starts.from.toString(), to: starts.to.toString() },
  };
}) satisfies PageServerLoad;

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

/** What the form says, and the pattern it was loaded with (CODE-14). */
function sent(form: FormData): { values: PatternValues; loaded: string | undefined } {
  const field = (name: string) => text(form.get(name));
  return {
    values: {
      kind: field('kind'),
      days: form.getAll('days').map(text),
      fromDay: field('fromDay'),
      start: field('start'),
      from: field('from'),
      toDay: field('toDay'),
      to: field('to'),
    },
    loaded: field('loaded') || undefined,
  };
}

export const actions = {
  // Shows what the pattern would mean, without setting it (ADR-0005 §2, clarification).
  preview: async ({ locals, params, request }) => {
    const context = await patternContext(locals);
    const { values } = sent(await request.formData());
    const input = { member: params.member, ...patternInput(values) };
    const result = await previewPattern(context, input);
    if (result.ok) {
      const preview = { pattern: patternData(result.pattern), next: result.next.map(timeHere) };
      return { values, preview };
    }
    // What was entered stays in the form (UI-10).
    if (result.error === 'invalid') return fail(400, { values, invalid: result.fields });
    error(status(result.error));
  },
  set: async ({ locals, params, request }) => {
    const context = await patternContext(locals);
    const { values, loaded } = sent(await request.formData());
    const input = { member: params.member, loaded, ...patternInput(values) };
    const result = await setPattern(context, input);
    if (result.ok) return { done: 'set' as const };
    if (result.error === 'invalid') return fail(400, { values, invalid: result.fields });
    // Their input stays, next to the pattern as it is now (CODE-14).
    if (result.error === 'conflict') return fail(409, { values, conflict: true });
    error(status(result.error));
  },
  remove: async ({ locals, params, request }) => {
    const context = await patternContext(locals);
    const { loaded } = sent(await request.formData());
    const result = await removePattern(context, { member: params.member, loaded });
    if (result.ok) return { done: 'removed' as const };
    if (result.error === 'conflict') return fail(409, { conflict: true });
    error(status(result.error));
  },
} satisfies Actions;
