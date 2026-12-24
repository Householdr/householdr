import {
  accountGuardians,
  accounts,
  accountSuspended,
  countAllowed,
  guardianAnswers,
  guardianRequests,
  type Database,
  type GuardianRequestKind,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { householdDate } from '@householdr/domain';
import { and, asc, eq, lte } from 'drizzle-orm';
import * as v from 'valibot';
import { childBirthDate } from '../households/profile-fields';
import type { Clock } from '../ports';
import { hasHeadPowers } from '../households/sign-in-methods';
import { canForGuarded } from './account';
import { queueAccountEmail } from './account-email';
import { guardiansOf } from './take-over';

// What the guardians of a child's managed account decide together (ADR-0033): one asks, every other
// one agrees, and the last to agree carries it out, as the one who asked. No answer means no.

interface RequestsContext {
  db: Database;
  clock: Clock;
}

/** How long the others have to answer (ADR-0033, clarification). */
const requestTime = Temporal.Duration.from({ hours: 7 * 24 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

const actionOf = {
  'account.delete': 'account.delete',
  'account.birth-date': 'account.birthDate',
} as const satisfies Record<GuardianRequestKind, string>;

/** Whether guardian `account` could do `kind` to `child` themself, but for the others' say. */
async function couldThemself(
  context: { db: Database | Transaction; clock: Clock },
  account: string,
  kind: GuardianRequestKind,
  child: string,
): Promise<boolean> {
  const { db } = context;
  if (await isSuspended(db, account)) return false;
  return canForGuarded(context, account, actionOf[kind], child);
}

async function isSuspended(db: Database | Transaction, account: string): Promise<boolean> {
  const [row] = await db
    .select({ suspended: accountSuspended(accounts.id) })
    .from(accounts)
    .where(eq(accounts.id, account));
  return row?.suspended ?? false;
}

/** What a request asks for (CODE-12). */
const asking = (today: Temporal.PlainDate) =>
  v.variant('kind', [
    v.object({ kind: v.literal('account.delete'), child: v.pipe(v.string(), v.uuid()) }),
    v.object({
      kind: v.literal('account.birth-date'),
      child: v.pipe(v.string(), v.uuid()),
      birthDate: childBirthDate(today),
    }),
  ]);

export type AskGuardiansResult =
  | { ok: true }
  /** Not a guardian of that child who could do it, but for the others. */
  | { ok: false; error: 'not-allowed' }
  /** The child's account is suspended, so the operator does it by hand (ADR-0018 §2). */
  | { ok: false; error: 'suspended' }
  /** Nobody else guards the child, so there is nobody to ask. */
  | { ok: false; error: 'alone' }
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  | { ok: false; error: 'invalid' }
  /** Something is asked about this child already, by them or by another guardian. */
  | { ok: false; error: 'asked-already' }
  /** The account asked too often: try again later (ADR-0017 §5). */
  | { ok: false; error: 'later' };

/**
 * Guardian `account` asks the others to agree to delete a child's managed account, or to change its
 * birth date (ADR-0033). Each of them gets an e-mail that names nobody (ADR-0014 §2, clarification).
 * There is one request at a time for a child, so of two at once only one goes through. As each sends
 * e-mails, also after withdrawing one, an account asks at most 3 a day (SEC-9, ADR-0017 §5).
 */
export async function askGuardians(
  {
    db,
    clock,
    queue,
    account,
    recentSignIn,
    counterKey,
  }: RequestsContext & {
    queue: JobQueue;
    account: string;
    recentSignIn: boolean;
    counterKey: (kind: 'guardian-requests:day', account: string) => string;
  },
  input: unknown,
): Promise<AskGuardiansResult> {
  const now = clock.now();
  const parsed = v.safeParse(asking(householdDate(now, 'UTC')), input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { kind, child } = parsed.output;
  return db.transaction(async (tx): Promise<AskGuardiansResult> => {
    // Held before a request about it, as deleting it does, so its guardians stay the same.
    await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, child)).for('share');
    if (!(await couldThemself({ db: tx, clock }, account, kind, child))) {
      return { ok: false, error: 'not-allowed' };
    }
    if (await isSuspended(tx, child)) return { ok: false, error: 'suspended' };
    const others = (await guardiansOf(tx, child)).filter((id) => id !== account).sort();
    if (others.length === 0) return { ok: false, error: 'alone' };
    if (!recentSignIn) return { ok: false, error: 'not-recent' };
    // One that is over, and that the job hasn't deleted yet.
    await tx
      .delete(guardianRequests)
      .where(
        and(eq(guardianRequests.childId, child), lte(guardianRequests.expiresAt, asDate(now))),
      );
    const day = Temporal.Duration.from({ hours: 24 });
    const allowance = { key: counterKey('guardian-requests:day', account), max: 3, window: day };
    if (!(await countAllowed(tx, [allowance], now))) return { ok: false, error: 'later' };
    const { birthDate } = { birthDate: null, ...parsed.output };
    const [asked] = await tx
      .insert(guardianRequests)
      .values({
        ...{ childId: child, askedBy: account, kind, expiresAt: asDate(now.add(requestTime)) },
        birthDate: birthDate?.toString() ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: guardianRequests.id });
    if (!asked) return { ok: false, error: 'asked-already' };
    for (const guardian of others) await queueAccountEmail(tx, queue, guardian, 'guardians-asked');
    return { ok: true };
  });
}

/** A request about a child, as one of their guardians sees it. */
export interface GuardianRequest {
  id: string;
  /** The child's name, which every guardian of the account knows. */
  child: string;
  kind: GuardianRequestKind;
  /** The new birth date, as `YYYY-MM-DD`, when that is what is asked. */
  birthDate: string | null;
  /** Whether they asked it themself, and can withdraw it. */
  own: boolean;
  /** Whether it waits for others only, as they agreed or asked it. */
  agreed: boolean;
  /** Until when it can be answered. */
  until: Temporal.Instant;
}

/**
 * The requests about the children whose managed account `account` guards, the oldest first; none
 * without the powers of a guardian (ADR-0010 §3, ADR-0030 §2). It says that someone asks, not who: a
 * guardian knows the others only as such (ADR-0018 §6).
 */
export async function guardianRequestsFor(
  { db, clock }: RequestsContext,
  account: string,
): Promise<GuardianRequest[]> {
  if (!(await hasHeadPowers({ db, clock }, account))) return [];
  const rows = await db
    .select({ request: guardianRequests, child: accounts.name })
    .from(guardianRequests)
    .innerJoin(accounts, eq(accounts.id, guardianRequests.childId))
    .innerJoin(accountGuardians, eq(accountGuardians.childId, guardianRequests.childId))
    .where(eq(accountGuardians.guardianId, account))
    .orderBy(asc(guardianRequests.createdAt), asc(guardianRequests.id));
  const now = clock.now().epochMilliseconds;
  const open = rows.filter(({ request }) => request.expiresAt.getTime() > now);
  return Promise.all(
    open.map(async ({ request, child }) => {
      const own = request.askedBy === account;
      const missing = await missingFor({ db, clock }, request);
      return {
        ...{ id: request.id, child, kind: request.kind, birthDate: request.birthDate, own },
        // When the last guardian to answer is gone, any of those who agreed carries it out.
        agreed: own || (missing.size > 0 && !missing.has(account)),
        until: Temporal.Instant.fromEpochMilliseconds(request.expiresAt.getTime()),
      };
    }),
  );
}

/** The guardians there are now who still have to agree to `request`, besides who asked it. */
async function missingFor(
  context: { db: Database | Transaction; clock: Clock },
  { id, childId, askedBy, kind }: typeof guardianRequests.$inferSelect,
) {
  const { db } = context;
  const others = (await guardiansOf(db, childId)).filter((guardian) => guardian !== askedBy);
  const agreed = await db
    .select({ guardian: guardianAnswers.guardianId })
    .from(guardianAnswers)
    .where(eq(guardianAnswers.requestId, id));
  const missing = new Set(others);
  for (const { guardian } of agreed) {
    // As whoever asked: an answer counts while they could do it themself (ADR-0030 §2).
    if (await couldThemself(context, guardian, kind, childId)) missing.delete(guardian);
  }
  return missing;
}

/** What a request asks for, so that agreeing to one thing is no leave for another. */
type Wish = Pick<typeof guardianRequests.$inferSelect, 'childId' | 'kind' | 'birthDate'>;

/**
 * Where request `id` for exactly `wish` stands: whether every other guardian there is by now agreed,
 * and the one who asked could still do it themself (ADR-0033). It is held until `tx` ends, so nobody
 * withdraws or refuses it while it is carried out. The caller holds the child's account, so its
 * guardians stay the same.
 */
export async function requestStands(
  { db: tx, clock }: { db: Transaction; clock: Clock },
  id: string,
  { childId: child, kind, birthDate }: Wish,
): Promise<'agreed' | 'waiting' | 'lapsed'> {
  const [request] = await tx
    .select()
    .from(guardianRequests)
    .where(and(eq(guardianRequests.id, id), eq(guardianRequests.childId, child)))
    .for('update');
  if (!request || request.expiresAt.getTime() <= clock.now().epochMilliseconds) return 'lapsed';
  if (request.kind !== kind || request.birthDate !== birthDate) return 'lapsed';
  if (!(await couldThemself({ db: tx, clock }, request.askedBy, request.kind, child))) {
    return 'lapsed';
  }
  return (await missingFor({ db: tx, clock }, request)).size > 0 ? 'waiting' : 'agreed';
}

const which = v.object({ request: v.pipe(v.string(), v.uuid()) });
const answering = v.object({ ...which.entries, answer: v.picklist(['yes', 'no']) });

/** What there is to carry out, once an answer may have been the last. */
interface AgreedRequest {
  id: string;
  child: string;
  askedBy: string;
  kind: GuardianRequestKind;
  birthDate: string | null;
}

export type GuardianAnswerResult =
  /** They don't agree, which ends it. */
  | { ok: true; refused: true }
  | { ok: true; refused: false; request: AgreedRequest }
  /** Over, or none that is theirs to answer. */
  | { ok: false; error: 'not-found' }
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' };

/**
 * Guardian `account` answers a request of another guardian (ADR-0033). It takes the powers of a
 * guardian, which wait after a recovery (ADR-0010 §3, ADR-0030 §2), and agreeing a recent sign-in, as
 * doing it alone does. Agreeing twice counts once (CODE-19).
 */
export async function answerGuardians(
  {
    db,
    clock,
    account,
    recentSignIn,
  }: RequestsContext & { account: string; recentSignIn: boolean },
  input: unknown,
): Promise<GuardianAnswerResult> {
  const gone = { ok: false, error: 'not-found' } as const;
  const parsed = v.safeParse(answering, input);
  if (!parsed.success) return gone;
  const { request: id, answer } = parsed.output;
  return db.transaction(async (tx): Promise<GuardianAnswerResult> => {
    const [request] = await tx
      .select()
      .from(guardianRequests)
      .where(eq(guardianRequests.id, id))
      .for('update');
    if (!request || request.expiresAt.getTime() <= clock.now().epochMilliseconds) return gone;
    const { childId: child, askedBy, kind, birthDate } = request;
    if (askedBy === account || !(await couldThemself({ db: tx, clock }, account, kind, child))) {
      return gone;
    }
    if (answer === 'no') {
      await tx.delete(guardianRequests).where(eq(guardianRequests.id, id));
      return { ok: true, refused: true };
    }
    if (!recentSignIn) return { ok: false, error: 'not-recent' };
    await tx
      .insert(guardianAnswers)
      .values({ requestId: id, guardianId: account })
      .onConflictDoNothing();
    return { ok: true, refused: false, request: { id, child, askedBy, kind, birthDate } };
  });
}

/** Whoever asked withdraws their request, whatever was answered. Returns whether it was there. */
export async function withdrawRequest(
  { db }: Pick<RequestsContext, 'db'>,
  account: string,
  input: unknown,
): Promise<boolean> {
  const parsed = v.safeParse(which, input);
  if (!parsed.success) return false;
  const { request } = parsed.output;
  const withdrawn = await db
    .delete(guardianRequests)
    .where(and(eq(guardianRequests.id, request), eq(guardianRequests.askedBy, account)))
    .returning({ id: guardianRequests.id });
  return withdrawn.length > 0;
}

/** Deletes request `id`, which came to nothing. Returns whether it was still there. */
export async function dropRequest(db: Database | Transaction, id: string): Promise<boolean> {
  const dropped = await db
    .delete(guardianRequests)
    .where(eq(guardianRequests.id, id))
    .returning({ id: guardianRequests.id });
  return dropped.length > 0;
}

/** Whether a request about `child` is open now, whoever asked it. */
export async function isAsked({ db, clock }: RequestsContext, child: string): Promise<boolean> {
  const [request] = await db
    .select({ until: guardianRequests.expiresAt })
    .from(guardianRequests)
    .where(eq(guardianRequests.childId, child));
  return request !== undefined && request.until.getTime() > clock.now().epochMilliseconds;
}

/** Deletes the requests nobody answered in time (ADR-0012 §2, clarification), and says how many. */
export async function deleteExpiredGuardianRequests({ db, clock }: RequestsContext) {
  const expired = await db
    .delete(guardianRequests)
    .where(lte(guardianRequests.expiresAt, asDate(clock.now())))
    .returning({ id: guardianRequests.id });
  return expired.length;
}
