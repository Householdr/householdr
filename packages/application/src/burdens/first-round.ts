import { comparisons, households, inHousehold, members, type Transaction } from '@householdr/db';
import {
  can,
  firstRound,
  householdDate,
  inRandomOrder,
  type Member,
  type Role,
} from '@householdr/domain';
import { and, eq, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import type { HouseholdContext } from '../households/context';
import { isCurrentMember } from '../households/former-members';
import { onlyMemberOf } from '../households/household-of-one';
import type { Random } from '../ports';
import { justTheName } from '../tasks/task-name';
import { comparisonAnswer } from './answer-comparison';
import type { ComparedTask } from './comparison-game';
import { burdenTasks, memberBurdens } from './household-burdens';

/**
 * Where member `memberId`'s first round of the comparison game stands (ADR-0007 §4, clarification):
 * what it asks next after the pairs `skipped` in a row, or null while there is nothing to ask. That
 * is so once it is over, once they gave as many answers in the game itself, with fewer than two
 * tasks, and until the household has started, as its tasks are still being chosen then.
 */
async function roundOf(tx: Transaction, context: HouseholdContext, memberId: string, skipped = 0) {
  const [household] = await tx
    .select({
      name: households.name,
      timeZone: households.timeZone,
      firstPlanWeek: households.firstPlanWeek,
    })
    .from(households);
  if (!household) throw new Error('The household of a member is gone.');
  const [member] = await tx
    .select({ over: members.firstRoundOver })
    .from(members)
    .where(eq(members.id, memberId));
  const over = member?.over ?? true;
  if (over || household.firstPlanWeek === null) {
    return {
      household: household.name,
      over,
      tasks: [],
      estimates: new Map(),
      answers: [],
      next: null,
    };
  }
  const tasks = await burdenTasks(tx, householdDate(context.clock.now(), household.timeZone));
  const { estimates, answers } = await memberBurdens(tx, memberId, tasks);
  const next = firstRound(estimates, answers, skipped);
  return { household: household.name, over, tasks, estimates, answers, next };
}

/** A child whose first round a head sees on the household's page: only whether it was done. */
interface ChildRound {
  /** The child's member ID. */
  child: string;
  done: boolean;
}

/**
 * Whether the member is offered their first round now, and, for a head, the children without an
 * account who did theirs or can start it on a shared device (ADR-0007 §4, clarifications).
 */
export async function firstRounds(
  context: HouseholdContext,
): Promise<{ offered: boolean; children: ChildRound[] }> {
  const self = context.member;
  if (!can(self, { action: 'comparison.play', member: self })) {
    return { offered: false, children: [] };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    // Offered once there is someone to divide with (ADR-0036 §5).
    if ((await onlyMemberOf(tx)) !== undefined) {
      return { offered: false, children: [] };
    }
    const { next } = await roundOf(tx, context, self.id);
    const profiles = await tx.select(playerColumns).from(members).where(isCurrentMember);
    const children: ChildRound[] = [];
    for (const profile of profiles) {
      if (profile.id === self.id || !mayPlayAs(self, profile)) continue;
      const round = await roundOf(tx, context, profile.id);
      if (round.over || round.next) children.push({ child: profile.id, done: round.over });
    }
    return { offered: next !== null, children };
  });
}

const playerColumns = {
  id: members.id,
  name: members.name,
  role: members.role,
  hasAccount: sql<boolean>`${members.accountId} is not null`,
};

/** Themselves, or for a head a child without an account (ADR-0003 §5, ADR-0010 §7). */
const mayPlayAs = (self: Member, player: { id: string; role: Role; hasAccount: boolean }) =>
  can(self, { action: 'comparison.play', member: { ...player, twoFactor: false } });

/** Whose round it is: the member's own, unless a head names a child without an account. */
const player = { member: v.optional(v.pipe(v.string(), v.uuid())) };

type NoPlayer =
  /** Only a member with an account plays, or a head for a child without one (ADR-0010 §7). */
  | { ok: false; error: 'not-allowed' }
  /** No such member in the household now. */
  | { ok: false; error: 'not-found' };

/** The member `id`, or the one acting, if the one acting may play as them. */
async function playerOf(
  tx: Transaction,
  self: Member,
  id = self.id,
  { lock = false } = {},
): Promise<{ ok: true; id: string; name: string } | NoPlayer> {
  const query = tx
    .select(playerColumns)
    .from(members)
    .where(and(eq(members.id, id), isCurrentMember));
  const [found] = await (lock ? query.for('no key update') : query);
  if (!found) return { ok: false, error: 'not-found' };
  if (!mayPlayAs(self, found)) return { ok: false, error: 'not-allowed' };
  return { ok: true, id: found.id, name: found.name };
}

/** How many pairs were skipped in a row, none unless said (CODE-12). */
const fields = v.object({
  ...player,
  skipped: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(0)), 0),
});

type FirstRoundResult =
  | {
      ok: true;
      /** The household's name. */
      household: string;
      /** The name of whose round it is. */
      player: string;
      skipped: number;
      /** The two tasks to ask about, in the order to show them, or null once the round is over. */
      next: {
        pair: readonly [ComparedTask, ComparedTask];
        /** Which question it is, from 1, and of how many. */
        question: number;
        questions: number;
      } | null;
    }
  | NoPlayer
  | { ok: false; error: 'invalid' }
  /** It isn't over, but there is nothing to ask now, so it isn't offered either. */
  | { ok: false; error: 'nothing-to-ask' };

/**
 * What the first round of the comparison game asks next (ADR-0007 §4), in a random order as in the
 * game (ADR-0003 §3a, clarification): the member's own, or for a head that of a child without an
 * account, on a device the head hands over. It never gives back what was answered.
 */
export async function viewFirstRound(
  context: HouseholdContext & { random: Random },
  input: unknown,
): Promise<FirstRoundResult> {
  const self = context.member;
  if (!can(self, { action: 'comparison.play', member: self })) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(fields, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { member, skipped } = parsed.output;
  return inHousehold(context.db, context.householdId, async (tx): Promise<FirstRoundResult> => {
    const found = await playerOf(tx, context.member, member);
    if (!found.ok) return found;
    const { household, over, tasks, next } = await roundOf(tx, context, found.id, skipped);
    const round = { ok: true as const, household, player: found.name, skipped };
    if (over) return { ...round, next: null };
    if (!next) return { ok: false, error: 'nothing-to-ask' };
    const [first, second] = inRandomOrder(next.pair, context.random.next()).map((id) => {
      const task = tasks.find((one) => one.id === id);
      if (!task) throw new Error('The round asks about a task it was not given.');
      return { id, ...justTheName(task) };
    });
    if (!first || !second) throw new Error('A pair is two tasks.');
    const { question, questions } = next;
    return { ...round, next: { pair: [first, second], question, questions } };
  });
}

type AnswerFirstRoundResult =
  | { ok: true }
  | NoPlayer
  /** Not two different tasks of the household that the game compares, one of them chosen. */
  | { ok: false; error: 'invalid' };

/** An answer, and whose it is. */
const answerFields = v.intersect([comparisonAnswer, v.object(player)]);

/**
 * Records an answer in the first round of the member, or of the child a head handed the device to, as
 * that member's own evidence like any in the game (ADR-0003 §3a), and ends the round with the last one (ADR-0007 §4, clarification). An answer sent
 * twice, or once the round is over, changes nothing. No event, notification or log entry tells of it
 * (ADR-0003 §5).
 */
export async function answerFirstRound(
  context: HouseholdContext,
  input: unknown,
): Promise<AnswerFirstRoundResult> {
  const self = context.member;
  if (!can(self, { action: 'comparison.play', member: self })) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(answerFields, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const {
    tasks: [first, second],
    harder,
    member,
  } = parsed.output;
  const easier = harder === first ? second : first;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<AnswerFirstRoundResult> => {
    const { actor } = await holdHousehold(tx, context);
    // One answer at a time, so that one sent twice counts once.
    const found = await playerOf(tx, actor, member, { lock: true });
    if (!found.ok) return found;
    const { tasks, estimates, answers, next } = await roundOf(tx, context, found.id);
    if (!next) return { ok: true };
    if (![harder, easier].every((id) => tasks.some((task) => task.id === id))) {
      return { ok: false, error: 'invalid' };
    }
    const pair = [harder, easier];
    if (answers.some((one) => pair.includes(one.harder) && pair.includes(one.easier))) {
      return { ok: true };
    }
    await tx.insert(comparisons).values({
      householdId,
      memberId: found.id,
      harderTaskId: harder,
      easierTaskId: easier,
      answeredAt: new Date(context.clock.now().epochMilliseconds),
    });
    if (!firstRound(estimates, [...answers, { harder, easier }])) await endRound(tx, found.id);
    return { ok: true };
  });
}

/**
 * Skips the member's first round, or what is left of it: it isn't offered again (ADR-0007 §4,
 * clarification). What they answered stays, and so does the game.
 */
export async function skipFirstRound(
  context: HouseholdContext,
): Promise<{ ok: true } | { ok: false; error: 'not-allowed' }> {
  const self = context.member;
  if (!can(self, { action: 'comparison.play', member: self })) {
    return { ok: false, error: 'not-allowed' };
  }
  await inHousehold(context.db, context.householdId, (tx) => endRound(tx, self.id));
  return { ok: true };
}

const endRound = (tx: Transaction, memberId: string) =>
  tx.update(members).set({ firstRoundOver: true }).where(eq(members.id, memberId));
