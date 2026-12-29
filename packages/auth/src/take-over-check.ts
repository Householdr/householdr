import {
  accountNamed,
  agesTooHigh,
  canForGuarded,
  pushToAccount,
  takeOverDay,
  takeOverTime,
  tellGuardian,
  type AgeAsked,
  type Clock,
  type Logger,
} from '@householdr/application';
import {
  queueJob,
  takeOverChecks,
  takeOvers,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { and, asc, eq, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { holdStartedEmail, queueTakeOverEmail } from './account-emails';
import { AccountGone } from './holds';
import { signUpRequest } from './sign-up';
import { caseNumber, theAccount } from './suspension';
import { checkTime, end, finish, holdWithGuardians, isLapsed } from './take-over';

// A guardian reports that they don't think their child asked to take the account over, and the
// operator checks that with the child (ADR-0043 §3).

interface CheckContext {
  db: Database;
  clock: Clock;
  queue: JobQueue;
}

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
const asInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

const reporting = v.object({ child: v.pipe(v.string(), v.uuid()) });

export type ReportTakeOverResult =
  | { ok: true }
  /** Not a child whose managed account they guard. */
  | { ok: false; error: 'not-allowed' }
  /** Not open any more: it ended, or is done. */
  | { ok: false; error: 'not-open' }
  /** The operator found that it was the child, which nobody reports again. */
  | { ok: false; error: 'checked' };

/**
 * Has the operator check with the child that they asked to take their account over, for one of its
 * guardians (ADR-0043 §3): it then waits for that. Nothing keeps who reported it, and reporting it
 * again changes nothing. The worker tells everyone involved, and the operator.
 */
export async function reportTakeOver(
  { db, clock, queue }: CheckContext,
  guardian: string,
  input: unknown,
): Promise<ReportTakeOverResult> {
  const parsed = v.safeParse(reporting, input);
  if (!parsed.success) return { ok: false, error: 'not-allowed' };
  const { child } = parsed.output;
  return db.transaction(async (tx): Promise<ReportTakeOverResult> => {
    if (!(await canForGuarded({ db: tx, clock }, guardian, 'account.reportTakeOver', child))) {
      return { ok: false, error: 'not-allowed' };
    }
    const [open] = await tx
      .select({ reportedAt: takeOvers.reportedAt, approvedAt: takeOvers.approvedAt })
      .from(takeOvers)
      .where(eq(takeOvers.accountId, child))
      .for('update');
    if (!open) return { ok: false, error: 'not-open' };
    if (open.approvedAt) return { ok: false, error: 'checked' };
    if (open.reportedAt) return { ok: true };
    await tx
      .update(takeOvers)
      .set({ reportedAt: asDate(clock.now()) })
      .where(eq(takeOvers.accountId, child));
    await queueJob(queue, tx, 'take-overs', {});
    return { ok: true };
  });
}

/** How long after a report the operator is reminded, once (ADR-0043 §3). */
const reminderAfter = Temporal.Duration.from({ hours: 7 * 24 });

/** Which were reported, and wait for the operator. */
const waiting = and(isNotNull(takeOvers.reportedAt), isNull(takeOvers.approvedAt));

/**
 * Tells everyone involved of each report that came in, that it is being checked (ADR-0043 §4), and the
 * operator by `tellOperator`, then and again after 7 days without a decision (§3). One account's error
 * is logged by its id, and the job fails once all had their turn (CODE-3): the next run tries again.
 */
export async function tellOfChecks(
  context: CheckContext & {
    logger: Logger;
    tellOperator: (account: string) => Promise<void>;
  },
) {
  const { db, clock, logger, tellOperator } = context;
  const reminded = asDate(clock.now().subtract(reminderAfter));
  const untold = await db
    .select({ accountId: takeOvers.accountId })
    .from(takeOvers)
    .where(
      and(
        waiting,
        or(
          isNull(takeOvers.toldAt),
          isNull(takeOvers.operatorToldAt),
          and(
            lte(takeOvers.reportedAt, reminded),
            // Told only when it came in, within those 7 days.
            lt(takeOvers.operatorToldAt, sql`${takeOvers.reportedAt} + interval '7 days'`),
          ),
        ),
      ),
    );
  let failed = 0;
  for (const { accountId } of untold) {
    try {
      await db.transaction((tx) => tellFamily(tx, context, accountId));
      await tellOperator(accountId);
      await db
        .update(takeOvers)
        .set({ operatorToldAt: asDate(clock.now()) })
        .where(and(eq(takeOvers.accountId, accountId), waiting));
    } catch (error) {
      if (error instanceof AccountGone) continue;
      failed += 1;
      logger.error('take-over.not-told', { account: accountId }, error);
    }
  }
  if (failed > 0) throw new Error(`take-over.not-told: ${String(failed)} accounts`);
}

/** Tells everyone, once, that `accountId` being taken over is checked first. */
async function tellFamily(tx: Transaction, context: CheckContext, accountId: string) {
  const guardians = await holdWithGuardians(tx, accountId);
  const now = context.clock.now();
  const [open] = await tx
    .update(takeOvers)
    .set({ toldAt: asDate(now) })
    .where(and(eq(takeOvers.accountId, accountId), waiting, isNull(takeOvers.toldAt)))
    .returning({ email: takeOvers.email });
  if (!open) return;
  const to = { accountId, guardians, email: open.email };
  await tellAll(tx, context.queue, to, 'checking', now);
}

/**
 * Tells the child, the new address and every guardian of the check, never why (ADR-0043 §4). `at` is
 * the moment kept with it, by which a push finds out whether it still holds.
 */
async function tellAll(
  tx: Transaction,
  queue: JobQueue,
  { accountId, guardians, email }: { accountId: string; guardians: string[]; email: string },
  what: 'checking' | 'goes-ahead',
  at: Temporal.Instant,
) {
  const clock = { now: () => at };
  await queueTakeOverEmail(tx, queue, `take-over-${what}`, { accountId, email });
  await pushToAccount(tx, clock, accountId, `take-over-${what}`);
  for (const guardian of guardians) {
    await tellGuardian(tx, { queue, clock }, guardian, `child-take-over-${what}`);
  }
}

/** Names in the log, by id, each account that the operator still has to check (ADR-0043 §3). */
export async function logOpenChecks({ db, logger }: { db: Database; logger: Logger }) {
  const open = await db
    .select({ account: takeOvers.accountId })
    .from(takeOvers)
    .where(waiting)
    .orderBy(asc(takeOvers.reportedAt));
  for (const { account } of open) logger.warn('take-over.to-check', { account });
}

/** One that was reported, as the operator sees it: in ids and dates, without the new address. */
export interface OpenCheck {
  account: string;
  reported: Temporal.Instant;
  /** The day the 7 days are over, as `YYYY-MM-DD`. */
  day: string;
  /** Until when the operator can decide, or null when they found that it was the child. */
  until: Temporal.Instant | null;
  /** What each of the child's households asks, if one asks a higher age than they have (§5). */
  ages: AgeAsked[];
}

/** Every one that was reported and isn't done, the oldest first (ADR-0043 §3). */
export async function openChecks({
  db,
  clock,
}: Pick<CheckContext, 'db' | 'clock'>): Promise<OpenCheck[]> {
  const open = await db
    .select()
    .from(takeOvers)
    .where(isNotNull(takeOvers.reportedAt))
    .orderBy(asc(takeOvers.reportedAt));
  const checks: OpenCheck[] = [];
  for (const { accountId, startedAt, reportedAt, approvedAt } of open) {
    if (!reportedAt) continue;
    checks.push({
      account: accountId,
      reported: asInstant(reportedAt),
      day: takeOverDay(asInstant(startedAt)),
      until: approvedAt ? null : asInstant(reportedAt).add(checkTime),
      // After a yes, no household's age matters any more.
      ages: approvedAt ? [] : await agesTooHigh({ db, clock }, accountId),
    });
  }
  return checks;
}

/** What the operator's decision takes (CODE-12): for a yes, the address that the child named. */
const deciding = v.variant('decision', [
  v.object({ decision: v.literal('yes'), caseNumber, address: signUpRequest.entries.email }),
  v.object({ decision: v.literal('no'), caseNumber, address: v.optional(v.undefined()) }),
]);

export type TakeOverDecided =
  | {
      ok: true;
      accountId: string;
      /** It waits for the 7 days, is the child's own now, or ended; or the account is just deleted. */
      outcome: 'goes-ahead' | 'done' | 'ended' | 'deleted';
      /** The day the 7 days are over, as `YYYY-MM-DD`. */
      day: string;
      /** For a yes: what each household asks, if one asks a higher age than the child has (§5). */
      ages: AgeAsked[];
    }
  /** Not one account named, a decision, a case number and, for a yes only, an address. */
  | { ok: false; error: 'invalid' }
  /** No account has that id. */
  | { ok: false; error: 'not-found' }
  /** Its child isn't taking it over, or not any more. */
  | { ok: false; error: 'not-open' }
  /** Nobody reported it, so there is nothing to say yes to. */
  | { ok: false; error: 'not-reported' }
  /** A yes was given before. */
  | { ok: false; error: 'approved-already' }
  /** The 14 days are over, so it ends. */
  | { ok: false; error: 'lapsed' }
  /** The child named another address than the one it was asked with. */
  | { ok: false; error: 'other-address' };

/** Undoes everything, and carries what it came to: a refusal, or what a preview found. */
class Undone extends Error {
  constructor(readonly result: TakeOverDecided) {
    super('Nothing is kept.');
  }
}

/**
 * Keeps what the operator found when they checked with the child (ADR-0043 §3). It was the child: it
 * goes ahead, at once if the 7 days are over, and only the link at the new address stops it. It
 * wasn't: it ends, which the operator can also do later, or without a report, until it is done.
 * Everyone involved is told, not why. The log keeps the decision and the case number. It changes
 * nothing with `preview`, and says what it would do.
 */
export async function decideTakeOver(
  context: CheckContext,
  input: unknown,
  { preview }: { preview: boolean },
): Promise<TakeOverDecided> {
  const { db, clock } = context;
  const named = v.safeParse(accountNamed, input);
  const parsed = v.safeParse(deciding, input);
  if (!named.success || !parsed.success) return { ok: false, error: 'invalid' };
  const found = await theAccount(db, named.output);
  if (!found) return { ok: false, error: 'not-found' };
  const accountId = found.id;
  const decided = parsed.output;
  let result: Extract<TakeOverDecided, { ok: true }>;
  try {
    result = await db.transaction(async (tx) => {
      const outcome = await decide(tx, context, accountId, decided);
      if (preview || !outcome.ok) throw new Undone(outcome);
      await tx.insert(takeOverChecks).values({
        ...{ accountId, decision: decided.decision, caseNumber: decided.caseNumber },
        decidedAt: asDate(clock.now()),
      });
      return outcome;
    });
  } catch (error) {
    if (error instanceof Undone) return error.result;
    if (error instanceof AccountGone) return { ok: false, error: 'not-found' };
    throw error;
  }
  if (result.outcome !== 'done') return result;
  try {
    await finish(context, accountId);
  } catch (error) {
    // Between the decision, which is kept, and this.
    if (error instanceof AccountGone) return { ...result, outcome: 'deleted' };
    throw error;
  }
  // The new address may have got an account of its own by now, and then it ended.
  const still = await theAccount(db, { account: accountId });
  return { ...result, outcome: still?.managed ? 'ended' : 'done' };
}

async function decide(
  tx: Transaction,
  context: CheckContext,
  accountId: string,
  decided: v.InferOutput<typeof deciding>,
): Promise<TakeOverDecided> {
  const { clock } = context;
  // Held in the order that ending it takes (`holds.ts`).
  await holdStartedEmail(tx, accountId);
  const guardians = decided.decision === 'yes' ? await holdWithGuardians(tx, accountId) : [];
  const [open] = await tx
    .select({
      email: takeOvers.email,
      startedAt: takeOvers.startedAt,
      reportedAt: takeOvers.reportedAt,
      approvedAt: takeOvers.approvedAt,
      lapsed: sql<boolean>`coalesce(${isLapsed(clock)}, false)`,
    })
    .from(takeOvers)
    .where(eq(takeOvers.accountId, accountId));
  if (!open) return { ok: false, error: 'not-open' };
  const over = asInstant(open.startedAt).add(takeOverTime);
  const day = takeOverDay(asInstant(open.startedAt));
  if (decided.decision === 'no') {
    return (await end(tx, context, accountId))
      ? { ok: true, accountId, outcome: 'ended', day, ages: [] }
      : { ok: false, error: 'not-open' };
  }
  if (!open.reportedAt) return { ok: false, error: 'not-reported' };
  if (open.approvedAt) return { ok: false, error: 'approved-already' };
  if (open.lapsed) return { ok: false, error: 'lapsed' };
  if (open.email !== decided.address) return { ok: false, error: 'other-address' };
  const ages = await agesTooHigh({ db: tx, clock }, accountId);
  const now = clock.now();
  await tx
    .update(takeOvers)
    .set({ approvedAt: asDate(now) })
    .where(eq(takeOvers.accountId, accountId));
  // Then it is done at once, and everyone is told that instead.
  if (Temporal.Instant.compare(over, now) <= 0) {
    return { ok: true, accountId, outcome: 'done', day, ages };
  }
  const to = { accountId, guardians, email: open.email };
  await tellAll(tx, context.queue, to, 'goes-ahead', now);
  return { ok: true, accountId, outcome: 'goes-ahead', day, ages };
}

/** How long a decision stays in the operator's log (ADR-0043 §6). */
const kept = Temporal.Duration.from({ hours: 365 * 24 });

/** Deletes the decisions of more than a year ago from that log. Runs twice harmlessly. */
export async function deleteOldTakeOverChecks({ db, clock }: Pick<CheckContext, 'db' | 'clock'>) {
  await db
    .delete(takeOverChecks)
    .where(lte(takeOverChecks.decidedAt, asDate(clock.now().subtract(kept))));
}
