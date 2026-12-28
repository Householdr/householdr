import {
  accountDataHouseholds,
  accountGuardians,
  accounts,
  countAllowed,
  guardianAnswers,
  guardianRequests,
  households,
  inHousehold,
  isSuspended,
  members,
  type Database,
  type GuardianRequestKind,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { householdDate, isAdultOn, type AccountAction } from '@householdr/domain';
import { and, asc, eq, gt, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import * as v from 'valibot';
import { guardiansWithASay } from '../households/guardians';
import { childBirthDate } from '../households/profile-fields';
import { hasHeadPowers } from '../households/sign-in-methods';
import type { Clock } from '../ports';
import { canForGuarded } from './account';
import { queueAccountEmail } from './account-email';
import { guardiansOf, takeOverStarted } from './take-over';

// What the guardians of a child decide together: about the child's managed account (ADR-0033), or
// about a profile without one, which a head asks (ADR-0029). One asks, every other guardian agrees,
// and the last to agree carries it out, as the one who asked. No answer means no.

interface RequestsContext {
  db: Database;
  clock: Clock;
}

/** Reading or checking requests, also within a transaction. */
interface ReadingContext {
  db: Database | Transaction;
  clock: Clock;
}

/** Who asks, and what sending the others an e-mail takes. */
export interface Asker {
  queue: JobQueue;
  account: string;
  counterKey: (kind: 'guardian-requests:day', account: string) => string;
}

type RequestRow = typeof guardianRequests.$inferSelect;

/** What a request asks for, so that agreeing to one thing is no leave for another. */
type Wish = Pick<
  RequestRow,
  'childId' | 'householdId' | 'memberId' | 'kind' | 'name' | 'birthDate'
>;

/** To delete managed account `childId`, or change its birth date. */
export const accountWish = (
  childId: string,
  kind: 'account.delete' | 'account.birth-date',
  birthDate: string | null = null,
): Wish => ({ childId, kind, birthDate, householdId: null, memberId: null, name: null });

/** To delete profile `memberId`, or correct it to `to`. */
export const profileWish = (
  profile: { householdId: string; memberId: string },
  to?: { name: string; birthDate: string },
): Wish => ({
  ...profile,
  childId: null,
  kind: to ? 'profile.correct' : 'profile.delete',
  name: to?.name ?? null,
  birthDate: to?.birthDate ?? null,
});

/** How long the others have to answer (ADR-0033, clarification). */
const requestTime = Temporal.Duration.from({ hours: 7 * 24 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

const actionOf = {
  'account.delete': 'account.delete',
  'account.birth-date': 'account.birthDate',
} as const;

/** Whether guardian `account` could do `action` for `child` themself, but for the others' say. */
export async function couldThemself(
  context: ReadingContext,
  account: string,
  action: AccountAction,
  child: string,
): Promise<boolean> {
  if (await isSuspended(context.db, account)) return false;
  return canForGuarded(context, account, action, child);
}

/**
 * Whether `account` may decide about a child now: with two factors, and not while that waits after a
 * recovery (ADR-0010 §3, ADR-0030 §2), nor while it is suspended (ADR-0018 §8).
 */
const canDecide = async (context: ReadingContext, account: string): Promise<boolean> =>
  !(await isSuspended(context.db, account)) && (await hasHeadPowers(context, account));

/** The accounts with a say in what is asked, that of whoever asked it included. */
async function decidersOf(
  db: Database | Transaction,
  { childId, householdId, memberId }: Wish,
): Promise<string[]> {
  if (childId !== null) return guardiansOf(db, childId);
  if (householdId === null || memberId === null) return [];
  const guardians = await inHousehold(db, householdId, (tx) => guardiansWithASay(tx, memberId));
  return guardians.map(({ account }) => account);
}

/**
 * The child a request is about, as they are now, and for one about a profile the household's name,
 * but only for `reader` who is a member there now: nobody else learns of it (ADR-0018 §6).
 */
async function childOf(
  db: Database | Transaction,
  { childId, householdId, memberId }: Wish,
  reader: string,
): Promise<{ name: string; birthDate: string | null; household: string | null } | undefined> {
  const [child] =
    householdId !== null && memberId !== null
      ? await inHousehold(db, householdId, (tx) => {
          const own = tx
            .select({ name: households.name })
            .from(households)
            .innerJoin(members, eq(members.householdId, households.id))
            .where(eq(members.accountId, reader));
          return tx
            .select({
              name: members.name,
              birthDate: members.birthDate,
              household: sql<string | null>`(${own})`,
            })
            .from(members)
            .where(eq(members.id, memberId));
        })
      : await db
          .select({
            name: accounts.name,
            birthDate: accounts.birthDate,
            household: sql<null>`null`,
          })
          .from(accounts)
          .where(eq(accounts.id, childId ?? ''));
  return child;
}

/** What a request about an account asks for (CODE-12). */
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
  /** The child is taking the account over (ADR-0043 §5). */
  | { ok: false; error: 'taking-over' }
  /** Nobody else guards the child, so there is nobody to ask. */
  | { ok: false; error: 'alone' }
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  | { ok: false; error: 'invalid' }
  | NotAsked;

/** Why nothing was asked, though they may. */
export type NotAsked =
  /** Something is asked about this child already, by them or by someone else. */
  | { ok: false; error: 'asked-already' }
  /** The account asked too often: try again later (ADR-0017 §5). */
  | { ok: false; error: 'later' };

/**
 * Guardian `account` asks the others to agree to delete a child's managed account, or to change its
 * birth date (ADR-0033). Each of them gets an e-mail that names nobody (ADR-0014 §2, clarification).
 */
export async function askGuardians(
  context: RequestsContext & Asker & { recentSignIn: boolean },
  input: unknown,
): Promise<AskGuardiansResult> {
  const { db, clock, account } = context;
  const parsed = v.safeParse(asking(householdDate(clock.now(), 'UTC')), input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { kind, child } = parsed.output;
  return db.transaction(async (tx): Promise<AskGuardiansResult> => {
    // Held before a request about it, as deleting it does, so its guardians stay the same.
    await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, child)).for('share');
    if (!(await couldThemself({ db: tx, clock }, account, actionOf[kind], child))) {
      return { ok: false, error: 'not-allowed' };
    }
    if (await isSuspended(tx, child)) return { ok: false, error: 'suspended' };
    if (await takeOverStarted(tx, child)) return { ok: false, error: 'taking-over' };
    const others = (await guardiansOf(tx, child)).filter((id) => id !== account);
    if (others.length === 0) return { ok: false, error: 'alone' };
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    const { birthDate } = { birthDate: null, ...parsed.output };
    return askOthers(
      { tx, clock },
      context,
      others,
      accountWish(child, kind, birthDate?.toString()),
    );
  });
}

/**
 * Asks `others` to agree to `wish`, by an e-mail to each. The caller holds the child's account or
 * profile. There is one request at a time for a child, so of two at once only one goes through. As
 * each sends e-mails, also after withdrawing one, an account asks at most 3 a day (SEC-9, ADR-0017
 * §5).
 */
export async function askOthers(
  { tx, clock }: { tx: Transaction; clock: Clock },
  { queue, account, counterKey }: Asker,
  others: readonly string[],
  wish: Wish,
): Promise<{ ok: true } | NotAsked> {
  const now = clock.now();
  // One that is over, and that the job hasn't deleted yet.
  const about =
    wish.memberId === null
      ? eq(guardianRequests.childId, wish.childId ?? '')
      : eq(guardianRequests.memberId, wish.memberId);
  await tx.delete(guardianRequests).where(and(about, lte(guardianRequests.expiresAt, asDate(now))));
  const day = Temporal.Duration.from({ hours: 24 });
  const allowance = { key: counterKey('guardian-requests:day', account), max: 3, window: day };
  if (!(await countAllowed(tx, [allowance], now))) return { ok: false, error: 'later' };
  const [asked] = await tx
    .insert(guardianRequests)
    .values({ ...wish, askedBy: account, expiresAt: asDate(now.add(requestTime)) })
    .onConflictDoNothing()
    .returning({ id: guardianRequests.id });
  if (!asked) return { ok: false, error: 'asked-already' };
  for (const guardian of others.toSorted()) {
    await queueAccountEmail(tx, queue, guardian, 'guardians-asked');
  }
  return { ok: true };
}

/** A request about a child, as whoever asked it or has a say in it sees it. */
export interface GuardianRequest {
  id: string;
  child: string;
  /**
   * The household of the profile it is about, by name, or null when they aren't in it (ADR-0018 §6);
   * null too of one about an account.
   */
  household: string | null;
  kind: GuardianRequestKind;
  /** The new name, when that would change. */
  name: string | null;
  /** The new birth date, as `YYYY-MM-DD`, when that is asked; of a profile, when it would change. */
  birthDate: string | null;
  /** What a profile's birth date is now, when that would change. */
  oldBirthDate: string | null;
  /** Whether that date makes an adult of the child, which ends the guardianship (ADR-0029). */
  adult: boolean;
  /** Whether they asked it themself, and can withdraw it. */
  own: boolean;
  /** Whether it waits for others only, as they agreed or asked it. */
  agreed: boolean;
  /** Whether nobody can agree to it now, as the child is taking the account over (ADR-0043 §5). */
  takingOver: boolean;
  /** Until when it can be answered. */
  until: Temporal.Instant;
}

/**
 * The open requests that `account` asked or has a say in, the oldest first. Without a guardian's
 * powers (ADR-0010 §3, ADR-0030 §2) it gets none, and `held` says that there are. A request says
 * that someone asks, not who, and names the household only to its members (ADR-0018 §6).
 */
export async function guardianRequestsFor(
  { db, clock }: RequestsContext,
  account: string,
): Promise<{ requests: GuardianRequest[]; held: boolean }> {
  const now = clock.now();
  const guarded = db
    .select({ id: accountGuardians.childId })
    .from(accountGuardians)
    .where(eq(accountGuardians.guardianId, account));
  const rows = await db
    .select()
    .from(guardianRequests)
    .where(
      and(
        gt(guardianRequests.expiresAt, asDate(now)),
        or(
          eq(guardianRequests.askedBy, account),
          inArray(guardianRequests.childId, guarded),
          // The profiles they guard are in these; which of them, each request tells.
          inArray(guardianRequests.householdId, await accountDataHouseholds(db, account)),
        ),
      ),
    )
    .orderBy(asc(guardianRequests.createdAt), asc(guardianRequests.id));
  const theirs: RequestRow[] = [];
  for (const row of rows) {
    if (row.askedBy === account || (await decidersOf(db, row)).includes(account)) theirs.push(row);
  }
  if (theirs.length === 0) return { requests: [], held: false };
  if (!(await canDecide({ db, clock }, account))) return { requests: [], held: true };
  const today = householdDate(now, 'UTC');
  const requests: GuardianRequest[] = [];
  for (const request of theirs) {
    const child = await childOf(db, request, account);
    // Gone since it was listed.
    if (!child) continue;
    const { id, kind, name } = request;
    // Correcting a profile asks for both, so only what differs is a change.
    const unchanged = kind === 'profile.correct' && request.birthDate === child.birthDate;
    const birthDate = unchanged ? null : request.birthDate;
    const own = request.askedBy === account;
    const missing = await missingFor({ db, clock }, request);
    requests.push({
      ...{ id, child: child.name, household: child.household, kind, birthDate, own },
      oldBirthDate: kind === 'profile.correct' && birthDate !== null ? child.birthDate : null,
      name: name === child.name ? null : name,
      adult: birthDate !== null && isAdultOn(Temporal.PlainDate.from(birthDate), today),
      // When the last guardian to answer is gone, any of those who agreed carries it out.
      agreed: own || (missing.size > 0 && !missing.has(account)),
      takingOver: request.childId !== null && (await takeOverStarted(db, request.childId)) !== null,
      until: Temporal.Instant.fromEpochMilliseconds(request.expiresAt.getTime()),
    });
  }
  return { requests, held: false };
}

/** The guardians there are now who still have to agree to `request`, besides who asked it. */
async function missingFor(context: ReadingContext, request: RequestRow) {
  const { db } = context;
  const missing = new Set(await decidersOf(db, request));
  missing.delete(request.askedBy);
  const agreed = await db
    .select({ guardian: guardianAnswers.guardianId })
    .from(guardianAnswers)
    .where(eq(guardianAnswers.requestId, request.id));
  for (const { guardian } of agreed) {
    // As whoever asked: an answer counts while they could still give it (ADR-0030 §2).
    if (await canDecide(context, guardian)) missing.delete(guardian);
  }
  return missing;
}

/**
 * Where request `id` for exactly `wish` stands: whether every other guardian there is by now agreed,
 * and the one who asked could still do it themself; for a profile, the use case that carries it out
 * checks what a head may, as for anyone. It is held until `tx` ends, so nobody withdraws or refuses
 * it while it is carried out. The caller holds the child's account, or their household and profile,
 * so its guardians stay the same.
 */
export async function requestStands(
  { db: tx, clock }: { db: Transaction; clock: Clock },
  id: string,
  wish: Wish,
): Promise<'agreed' | 'waiting' | 'lapsed'> {
  const [request] = await tx
    .select()
    .from(guardianRequests)
    .where(eq(guardianRequests.id, id))
    .for('update');
  if (!request || request.expiresAt.getTime() <= clock.now().epochMilliseconds) return 'lapsed';
  const exactly = Object.keys(wish) as (keyof Wish)[];
  if (exactly.some((what) => request[what] !== wish[what])) return 'lapsed';
  const { childId, kind, askedBy } = request;
  const could =
    childId !== null && (kind === 'account.delete' || kind === 'account.birth-date')
      ? await couldThemself({ db: tx, clock }, askedBy, actionOf[kind], childId)
      : await canDecide({ db: tx, clock }, askedBy);
  if (!could) return 'lapsed';
  return (await missingFor({ db: tx, clock }, request)).size > 0 ? 'waiting' : 'agreed';
}

const which = v.object({ request: v.pipe(v.string(), v.uuid()) });
const answering = v.object({ ...which.entries, answer: v.picklist(['yes', 'no']) });

export type GuardianAnswerResult =
  /** They don't agree, which ends it. */
  | { ok: true; refused: true }
  | { ok: true; refused: false; request: RequestRow }
  /** Not while the child is taking the account over; it stays for its 7 days (ADR-0043 §5). */
  | { ok: false; error: 'taking-over' }
  /** Over, or none that is theirs to answer. */
  | { ok: false; error: 'not-found' }
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' };

/**
 * Guardian `account` answers what someone else asked (ADR-0029, ADR-0033). It takes a guardian's
 * powers, which wait after a recovery (ADR-0010 §3, ADR-0030 §2), and agreeing takes a recent sign-in
 * where doing it alone does: for all but correcting a profile. Agreeing twice counts once (CODE-19).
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
    const context = { db: tx, clock };
    if (
      request.askedBy === account ||
      !(await decidersOf(tx, request)).includes(account) ||
      !(await canDecide(context, account))
    ) {
      return gone;
    }
    if (answer === 'no') {
      await tx.delete(guardianRequests).where(eq(guardianRequests.id, id));
      return { ok: true, refused: true };
    }
    if (request.childId !== null && (await takeOverStarted(tx, request.childId))) {
      return { ok: false, error: 'taking-over' };
    }
    if (!recentSignIn && request.kind !== 'profile.correct') {
      return { ok: false, error: 'not-recent' };
    }
    await tx
      .insert(guardianAnswers)
      .values({ requestId: id, guardianId: account })
      .onConflictDoNothing();
    return { ok: true, refused: false, request };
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

/** What requests are about: a child's managed account, if they have one, and their profiles. */
interface AboutChild {
  child?: string;
  profiles: readonly string[];
}

const aboutChild = ({ child, profiles }: AboutChild) =>
  or(
    child === undefined ? undefined : eq(guardianRequests.childId, child),
    inArray(guardianRequests.memberId, [...profiles]),
  );

/**
 * Drops what is asked about managed account `child` and about its `profiles`, by whoever asked it, or
 * only by `askedBy`. The caller holds the account and the profiles' households.
 */
export async function dropRequestsAbout(
  tx: Transaction,
  about: AboutChild,
  askedBy?: readonly string[],
) {
  const asked = askedBy && inArray(guardianRequests.askedBy, [...askedBy]);
  await tx.delete(guardianRequests).where(and(aboutChild(about), asked));
}

/**
 * Ends the say of `account` in what is `about` a child that `guardians` decide about, itself or not
 * among them, as it stops guarding the child: what it asked goes, what it agreed to, and what nobody
 * is left to answer. The caller holds what `dropRequestsAbout` needs.
 */
export async function endSay(
  tx: Transaction,
  account: string,
  about: AboutChild,
  guardians: readonly string[],
) {
  const left = guardians.filter((guardian) => guardian !== account);
  // One who is left decides alone from now on; with nobody left, a head does.
  const over = left.length === 0 ? undefined : [account, ...(left.length === 1 ? left : [])];
  await dropRequestsAbout(tx, about, over);
  await dropAnswersOf(tx, account, about);
}

/** Takes back what `account` agreed to about a child it stops guarding, as `dropRequestsAbout`. */
async function dropAnswersOf(tx: Transaction, account: string, about: AboutChild) {
  const requests = tx
    .select({ id: guardianRequests.id })
    .from(guardianRequests)
    .where(aboutChild(about));
  await tx
    .delete(guardianAnswers)
    .where(
      and(eq(guardianAnswers.guardianId, account), inArray(guardianAnswers.requestId, requests)),
    );
}

/** Whether a request about managed account `child` is open now, whoever asked it. */
export const isAsked = (context: ReadingContext, child: string) =>
  isOpen(context, eq(guardianRequests.childId, child));

/** Whether a request about profile `member` is open now, whoever asked it. */
export const isAskedOfProfile = (context: ReadingContext, member: string) =>
  isOpen(context, eq(guardianRequests.memberId, member));

const isOpen = async ({ db, clock }: ReadingContext, about: SQL): Promise<boolean> =>
  (await db.$count(
    guardianRequests,
    and(about, gt(guardianRequests.expiresAt, asDate(clock.now()))),
  )) > 0;

/** What `account` asked, and what it agreed to, that isn't over, for its export (ADR-0012 §6). */
export async function requestsToExport(db: Database, account: string) {
  const named = async (rows: RequestRow[]) => {
    const found = [];
    for (const row of rows) {
      const child = await childOf(db, row, account);
      if (child) found.push({ ...row, child: child.name });
    }
    return found;
  };
  const asked = await db
    .select()
    .from(guardianRequests)
    .where(eq(guardianRequests.askedBy, account))
    .orderBy(asc(guardianRequests.createdAt));
  const answers = await db
    .select({ request: guardianRequests })
    .from(guardianAnswers)
    .innerJoin(guardianRequests, eq(guardianRequests.id, guardianAnswers.requestId))
    .where(eq(guardianAnswers.guardianId, account))
    .orderBy(asc(guardianRequests.createdAt));
  return {
    guardianRequests: (await named(asked)).map(
      ({ child, kind, name, birthDate, createdAt, expiresAt }) => ({
        ...{ child, kind, name, birthDate, askedAt: createdAt, until: expiresAt },
      }),
    ),
    agreedTo: (await named(answers.map(({ request }) => request))).map(
      ({ child, kind, name, birthDate }) => ({ child, kind, name, birthDate }),
    ),
  };
}

/** Deletes the requests nobody answered in time (ADR-0012 §2, clarification), and says how many. */
export async function deleteExpiredGuardianRequests({ db, clock }: RequestsContext) {
  const expired = await db
    .delete(guardianRequests)
    .where(lte(guardianRequests.expiresAt, asDate(clock.now())))
    .returning({ id: guardianRequests.id });
  return expired.length;
}
