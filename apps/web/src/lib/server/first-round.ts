import { answerFirstRound, viewFirstRound } from '@householdr/application';
import { error, fail, redirect } from '@sveltejs/kit';
import { nameOf } from '#lib/template-names.js';
import { authContext } from './auth.js';

// The first round of the comparison game (ADR-0007 §4), for the pages that ask it: a member's own,
// and the one a head hands the device over with.

/**
 * The household's context for the member opening a first round; the guard has checked that they are
 * one of its members (ADR-0017 §2). It exists only while its release flag is on (CODE-20).
 */
export async function firstRoundContext(locals: App.Locals) {
  if (!locals.flags['first-comparisons'] || !locals.membership) error(404);
  const { db, clock, random } = await authContext();
  return { db, clock, random, ...locals.membership };
}

/** Whose round a page is about, from its address: member `member`'s, or else the reader's own. */
interface Params {
  household: string;
  member?: string;
}

function refuse(problem: 'not-allowed' | 'not-found' | 'invalid'): never {
  error({ 'not-allowed': 403, 'not-found': 404, invalid: 400 }[problem]);
}

/**
 * What the round asks next, after the pairs skipped, or that it is over. With nothing to ask, the
 * household's page is where to go on.
 */
export async function firstRoundPage(locals: App.Locals, { household, member }: Params, url: URL) {
  const result = await viewFirstRound(await firstRoundContext(locals), {
    member,
    skipped: Number(url.searchParams.get('skipped') ?? 0),
  });
  if (!result.ok) {
    if (result.error === 'nothing-to-ask') redirect(303, `/households/${household}`);
    refuse(result.error);
  }
  const { next } = result;
  return {
    household: result.household,
    player: result.player,
    skipped: result.skipped,
    // Names in the reader's language (ADR-0016 §6).
    next: next && { ...next, pair: next.pair.map((task) => ({ id: task.id, name: nameOf(task) })) },
  };
}

/** Which of the two tasks is harder. The page asks the next pair, and never says what was answered. */
export async function answerFirstRoundPage(
  locals: App.Locals,
  { member }: Params,
  request: Request,
) {
  const context = await firstRoundContext(locals);
  const form = await request.formData();
  const result = await answerFirstRound(context, {
    member,
    tasks: form.getAll('tasks'),
    harder: form.get('harder'),
  });
  if (result.ok) return { answered: true };
  // A task may have gone since the page was loaded; the page asks the next pair.
  if (result.error === 'invalid') return fail(400, { refused: true });
  return refuse(result.error);
}
