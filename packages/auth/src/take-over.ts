import {
  endGuardianship,
  guardiansOf,
  lockHouseholdsOf,
  mayTakeOver,
  pushToAccount,
  resumeInHouseholds,
  takeOverDay,
  takeOverStarted,
  takeOverTime,
  tellGuardian,
  type Clock,
  type Logger,
} from '@householdr/application';
import {
  accountEmails,
  accounts,
  passkeys,
  refusedBy,
  takeOvers,
  verifications,
  type Transaction,
} from '@householdr/db';
import { and, eq, gt, isNotNull, isNull, lte, or } from 'drizzle-orm';
import * as v from 'valibot';
import {
  checkEmails,
  forgetEmailChanges,
  forgetHeldEmails,
  forgetStopLinks,
  forgetUnsentEmails,
  holdStartedEmail,
  queueAccountEmail,
  queueTakeOverEmail,
  resetToken,
} from './account-emails';
import {
  emailChangeLink,
  sendAddressLink,
  type EmailChangeContext,
  type EmailChangeRequestResult,
  type EmailChangeResult,
} from './email-change';
import { checkFactor, type Factor } from './factor';
import { AccountGone, holdAccount, whileSignedIn } from './holds';
import { hashOf, stopLinkId } from './links';
import { addingConfirmationsOf, approvedByGuardian } from './passkeys';
import type { Terms } from './passkey-sign-up';
import { endSessions, type Session } from './sessions';
import { signUpRequest } from './sign-up';
import { holdSuspension } from './suspension';

// A child takes over their managed account from its guardians, from the consent age (ADR-0010 §7),
// which takes 7 days (ADR-0043).

/**
 * Asks to take over the managed account of `session` with `input.email` as its address: it gets the
 * link that a new address of any account gets, within the same limits and with the same answer for
 * an address that has an account (`sendAddressLink`). It shows it is the child as adding a passkey
 * does: a guardian approved this device in the last 10 minutes, or one of the account's passkeys
 * (ADR-0010 §7, clarifications). Until the link is confirmed, nothing changes. While they are taking
 * it over already, they stop that first (ADR-0043 §1).
 */
export async function requestTakeOver(
  context: EmailChangeContext,
  session: Session,
  input: unknown,
  factor: Factor,
): Promise<EmailChangeRequestResult | { ok: false; error: 'open' }> {
  if (!(await mayTakeOver(context, session.accountId))) return { ok: false, error: 'not-allowed' };
  if (await takeOverStarted(context.db, session.accountId)) return { ok: false, error: 'open' };
  const parsed = v.safeParse(signUpRequest, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  if (!(await approvedByGuardian(context, session))) {
    const checked = await checkFactor(context, session, 'take-over', factor);
    if (!checked.ok) return checked;
  }
  return sendAddressLink(context, session, parsed.output.email);
}

type TakeOverResult =
  /** Done: a token to make the way to sign in with, as that of a reset link (ADR-0010 §8). */
  | { ok: true; token: string }
  /** It started, and takes effect on this day, as `YYYY-MM-DD` (ADR-0043 §1). */
  | { ok: true; day: string }
  /** The child has to accept the instance's terms; the link still works. */
  | { ok: false; error: 'terms' }
  | Extract<EmailChangeResult, { ok: false }>;

/** What confirming needs besides: the instance's terms, which the child accepts, if it has them. */
type TakeOverContext = EmailChangeContext & { terms: Terms | null };

/** The link no longer fits the account, thrown so that nothing is kept. */
class NotTakenOver extends Error {}

/** The address the account gets, and the terms accepted for it, if the instance has them. */
type Own = Pick<typeof takeOvers.$inferSelect, 'email' | 'termsVersion' | 'termsAcceptedAt'>;

/**
 * Confirms, once, that the managed account of `session` becomes the child's own, with the address
 * that the link with `token` was sent to. For a child that starts the 7 days, in which the account
 * stays as it is, and everyone involved is told (ADR-0043 §1, §4); for someone who turned 18 it is
 * done at once (`makeOwn`). A link that was used, or that no longer fits the account, changes
 * nothing: the account isn't managed any more, is being taken over already, is gone or suspended, or
 * its child isn't of the consent age. They accept the terms, as whoever makes an account does
 * (ADR-0010 §1, clarification), and the account keeps which version, and when.
 */
export async function takeOver(
  context: TakeOverContext,
  session: Session,
  token: string | undefined,
  { terms = false }: { terms?: boolean } = {},
): Promise<TakeOverResult> {
  const { accountId } = session;
  const link = await emailChangeLink(context, token);
  if (!link) return { ok: false, error: 'expired' };
  if (link.accountId !== accountId) return { ok: false, error: 'other-account' };
  if (context.terms && !terms) return { ok: false, error: 'terms' };
  const own: Own = {
    email: link.email,
    termsVersion: context.terms?.version ?? null,
    termsAcceptedAt: context.terms && asDate(context.clock.now()),
  };
  try {
    if ((await mayTakeOver(context, accountId)) === 'adult') {
      return { ok: true, token: await taken(context, session, link.id, own) };
    }
    const started = await start(context, session, link.id, own);
    return started.ok || started.error === 'taken' ? started : { ok: false, error: 'expired' };
  } catch (error) {
    if (error instanceof AccountGone || error instanceof NotTakenOver) {
      return { ok: false, error: 'expired' };
    }
    // Another account got the address in the meantime. The link is kept, and says so again.
    if (refusedBy(error, 'accounts_email_unique')) return { ok: false, error: 'taken' };
    throw error;
  }
}

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/** Starts the 7 days (ADR-0043 §1), and tells the child, the new address and every guardian (§4). */
function start(context: TakeOverContext, session: Session, link: string, own: Own) {
  const { accountId } = session;
  const { queue, clock } = context;
  return whileSignedIn(context, session, async (tx, hold) => {
    // The households first, so none changes country meanwhile, then what an account's changes hold, in
    // their order (`holds.ts`).
    await lockHouseholdsOf(tx, accountId);
    await tx
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.id, link))
      .for('update');
    // A second confirmation of the link waits here, and then finds it gone.
    const [held] = await tx
      .select({ id: verifications.id })
      .from(verifications)
      .where(eq(verifications.id, link))
      .for('update');
    if (!held) throw new NotTakenOver();
    // The link is kept, and says so again.
    if (await hasAccount(tx, own.email)) return { ok: false, error: 'taken' } as const;
    await forgetEmailChanges(tx, accountId);
    const guardians = await holdWithGuardians(tx, accountId);
    await hold();
    const child =
      !(await holdSuspension(tx, accountId)) &&
      (await mayTakeOver({ db: tx, clock }, accountId)) === 'child';
    if (!child) throw new NotTakenOver();
    const startedAt = clock.now();
    const [started] = await tx
      .insert(takeOvers)
      .values({ accountId, ...own, startedAt: asDate(startedAt) })
      // One at a time.
      .onConflictDoNothing()
      .returning({ id: takeOvers.accountId });
    if (!started) throw new NotTakenOver();
    await notSeenEnded(tx, accountId, false);
    await queueTakeOverEmail(tx, queue, 'take-over-started', { accountId, email: own.email });
    // Written at the moment it started, by which a push finds out whether that still goes on.
    const then = { now: () => startedAt };
    await pushToAccount(tx, then, accountId, 'take-over-started');
    for (const guardian of guardians) {
      await tellGuardian(tx, { queue, clock: then }, guardian, 'child-takes-over', accountId);
    }
    return { ok: true, day: takeOverDay(startedAt) } as const;
  });
}

const hasAccount = async (tx: Transaction, email: string) =>
  (await tx.$count(accounts, eq(accounts.email, email))) > 0;

/**
 * The child stops taking over the account of `session`, on any device where it is signed in
 * (ADR-0043 §2). Nothing had changed, and they can ask again. Once the operator found that it was the
 * child, only the link does (`stopTakeOverByLink`). Returns whether this stopped it.
 */
export async function stopTakeOver(
  context: Pick<EmailChangeContext, 'db' | 'clock' | 'queue'>,
  session: Session,
): Promise<boolean> {
  const stopped = await unlessGone(
    whileSignedIn(context, session, async (tx, hold) => {
      const ended = await end(tx, context, session.accountId, { unlessApproved: true });
      await hold();
      return ended;
    }),
  ).catch((error: unknown) => {
    if (error instanceof OnlyByLink) return false;
    throw error;
  });
  return stopped === true;
}

/** It was checked, so the app doesn't stop it any more, thrown so that nothing is kept (§2). */
class OnlyByLink extends Error {}

/** What came of `work`, or false when the account was deleted at that very moment. */
const unlessGone = <T>(work: Promise<T>) =>
  work.catch((error: unknown) => {
    if (error instanceof AccountGone) return false;
    throw error;
  });

/** Whether the link to stop it with `token`, sent to the new address, still works (ADR-0043 §2). */
export const stopLinkWorks = async (context: StopContext, token: string | undefined) =>
  (await stopLink(context, token)) !== null;

type StopContext = Pick<EmailChangeContext, 'db' | 'clock'>;

async function stopLink({ db, clock }: StopContext, token: string | undefined) {
  if (!token || token.length > 256) return null;
  const [link] = await db
    .select({ id: verifications.id, accountId: verifications.value })
    .from(verifications)
    .where(
      and(
        eq(verifications.identifier, hashOf(stopLinkId(token))),
        eq(verifications.purpose, 'take-over-stop'),
        gt(verifications.expiresAt, asDate(clock.now())),
      ),
    );
  return link ?? null;
}

/**
 * Whoever reads the new address stops it with the link sent there, without signing in (ADR-0043 §2).
 * Returns whether there was still something to stop.
 */
export async function stopTakeOverByLink(
  context: Pick<EmailChangeContext, 'db' | 'clock' | 'queue'>,
  token: string | undefined,
): Promise<boolean> {
  const link = await stopLink(context, token);
  if (!link) return false;
  const stopping = context.db.transaction(async (tx) => {
    // Held in the order that ending it takes. Without it, it ended, and may have been asked again.
    await holdStartedEmail(tx, link.accountId);
    const [held] = await tx
      .select({ id: verifications.id })
      .from(verifications)
      .where(eq(verifications.id, link.id))
      .for('update');
    return held !== undefined && end(tx, context, link.accountId);
  });
  return unlessGone(stopping);
}

/**
 * Ends taking over `accountId` inside `tx`, which changed nothing yet, and tells the child, the new
 * address and every guardian, without why (ADR-0043 §4). Returns whether it was open.
 */
export async function end(
  tx: Transaction,
  context: Pick<EmailChangeContext, 'clock' | 'queue'>,
  accountId: string,
  { unlessApproved = false } = {},
): Promise<boolean> {
  await forgetStopLinks(tx, accountId);
  const guardians = await holdWithGuardians(tx, accountId);
  const [ended] = await tx
    .delete(takeOvers)
    .where(eq(takeOvers.accountId, accountId))
    .returning({ email: takeOvers.email, approvedAt: takeOvers.approvedAt });
  if (!ended) return false;
  if (unlessApproved && ended.approvedAt) throw new OnlyByLink();
  await notSeenEnded(tx, accountId, true);
  await forgetHeldEmails(tx, accountId, checkEmails);
  const { email } = ended;
  await queueTakeOverEmail(tx, context.queue, 'take-over-ended', { accountId, email });
  await pushToAccount(tx, context.clock, accountId, 'take-over-ended');
  for (const guardian of guardians) {
    await tellGuardian(tx, context, guardian, 'child-take-over-ended');
  }
  return true;
}

/** Keeps whether the app still has to tell the child of `accountId` that it ended (ADR-0043 §4). */
const notSeenEnded = (tx: Transaction, accountId: string, takeOverEnded: boolean) =>
  tx.update(accounts).set({ takeOverEnded }).where(eq(accounts.id, accountId));

/**
 * Makes every account its child's own whose 7 days are over (ADR-0043 §1), whatever they did since:
 * the age isn't looked at again, nor whether they turned 18. One that was reported waits until the
 * operator found that it was the child, and ends when they didn't within 14 days (§3). The new address
 * gets a link to make a way to sign in, and later a reset link does the same (ADR-0010 §8). If the
 * address has an account by now, it ends instead (§5). One account's error is logged by its id, and the
 * job fails once all had their turn (CODE-3). Runs twice harmlessly.
 */
export async function finishTakeOvers(
  context: Pick<EmailChangeContext, 'db' | 'clock' | 'queue'> & { logger: Logger },
) {
  const { db, clock, logger } = context;
  const due = await db
    .select({ accountId: takeOvers.accountId })
    .from(takeOvers)
    .where(or(isDue(clock), isLapsed(clock)));
  let failed = 0;
  for (const { accountId } of due) {
    try {
      await finish(context, accountId);
    } catch (error) {
      // Deleted at that very moment, and this with it.
      if (error instanceof AccountGone) continue;
      failed += 1;
      logger.error('take-over.failed', { account: accountId }, error);
    }
  }
  if (failed > 0) throw new Error(`take-over.failed: ${String(failed)} accounts`);
}

const isDue = (clock: Clock) =>
  and(
    lte(takeOvers.startedAt, asDate(clock.now().subtract(takeOverTime))),
    or(isNull(takeOvers.reportedAt), isNotNull(takeOvers.approvedAt)),
  );

/** How long the operator has to check one that was reported (ADR-0043 §3). */
export const checkTime = Temporal.Duration.from({ hours: 14 * 24 });

/** Which were reported so long ago that the operator can't decide on them any more. */
export const isLapsed = (clock: Clock) =>
  and(
    isNull(takeOvers.approvedAt),
    lte(takeOvers.reportedAt, asDate(clock.now().subtract(checkTime))),
  );

/** The operator didn't decide, or the new address has an account by now: it ends instead. */
class Ended extends Error {}

/** Makes `accountId` the child's own if that is due, or ends it if it lapsed or its address is taken. */
export async function finish(
  context: Pick<EmailChangeContext, 'db' | 'clock' | 'queue'>,
  accountId: string,
): Promise<void> {
  const { db, clock, queue } = context;
  try {
    await db.transaction(async (tx) => {
      await holdAll(tx, accountId);
      const [open] = await tx
        .delete(takeOvers)
        .where(and(eq(takeOvers.accountId, accountId), or(isDue(clock), isLapsed(clock))))
        .returning();
      // Stopped, finished or reported just now.
      if (!open) throw new NotTakenOver();
      if (open.reportedAt && !open.approvedAt) throw new Ended();
      if (await hasAccount(tx, open.email)) throw new Ended();
      await endSessions(tx, accountId);
      await makeOwn(tx, context, accountId, open);
      await queueAccountEmail(tx, queue, accountId, 'took-over');
    });
  } catch (error) {
    if (error instanceof NotTakenOver) return;
    // Also when it got its account at that very moment.
    if (!(error instanceof Ended || refusedBy(error, 'accounts_email_unique'))) throw error;
    await db.transaction((tx) => end(tx, context, accountId));
  }
}

/** Takes the account over at once, for someone who turned 18, and gives the token of its result. */
function taken(
  context: TakeOverContext,
  { id: sessionId, accountId }: Session,
  link: string,
  own: Own,
): Promise<string> {
  const { auth, db, clock } = context;
  return db.transaction(async (tx) => {
    const links = await holdAll(tx, accountId);
    const ended = await endSessions(tx, accountId);
    const adult =
      // A second confirmation of the link waits for the first, and then finds it gone.
      links.includes(link) &&
      ended.includes(sessionId) &&
      !(await holdSuspension(tx, accountId)) &&
      (await takeOverStarted(tx, accountId)) === null &&
      (await mayTakeOver({ db: tx, clock }, accountId)) === 'adult';
    if (!adult) throw new NotTakenOver();
    await makeOwn(tx, context, accountId, own);
    return resetToken(tx, auth, own.email);
  });
}

/**
 * Holds the account's households, then what its changes hold, in their order (`holds.ts`), and drops
 * its e-mails and links on the way: also those for the guardians that aren't passed on yet, which
 * would go to the child now. Gives the links to confirm a new address that there were.
 */
async function holdAll(tx: Transaction, accountId: string): Promise<string[]> {
  await lockHouseholdsOf(tx, accountId);
  await forgetUnsentEmails(tx, accountId);
  const links = await forgetEmailChanges(tx, accountId);
  await forgetStopLinks(tx, accountId);
  await tx.delete(verifications).where(addingConfirmationsOf(accountId));
  await holdWithGuardians(tx, accountId);
  await forgetHeldEmails(tx, accountId);
  return links;
}

/**
 * Makes the managed account the child's own inside `tx`, all at once, with its new address (ADR-0010
 * §7, clarification). Its guardians no longer run it, and are each told. Every passkey goes, as its
 * caller ended every session, so nobody has a way in but whoever reads that address.
 */
async function makeOwn(
  tx: Transaction,
  { clock, queue }: Pick<EmailChangeContext, 'clock' | 'queue'>,
  accountId: string,
  { email, termsVersion, termsAcceptedAt }: Own,
) {
  const guardians = await endGuardianship(tx, accountId);
  const update = async () => {
    await tx
      .update(accounts)
      .set({
        ...{ managed: false, email, emailVerified: true, takeOverEnded: false },
        ...(termsVersion !== null && { termsVersion, termsAcceptedAt }),
        updatedAt: asDate(clock.now()),
      })
      .where(eq(accounts.id, accountId));
  };
  const [account] = await tx
    .select({ birthDate: accounts.birthDate })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  // An adult can run a household from now on, which goes on if nobody could (ADR-0018 §8).
  if (account?.birthDate === null) await resumeInHouseholds(tx, clock, accountId, update);
  else await update();
  await tx.delete(passkeys).where(eq(passkeys.userId, accountId));
  for (const guardian of guardians) {
    await tellGuardian(tx, { queue, clock }, guardian, 'child-took-over');
  }
}

/**
 * Holds the child's account, and its guardians' as an e-mail to them does, by id: none of them is
 * deleted before the e-mails refer to them. Gives the guardians there are then.
 */
export async function holdWithGuardians(tx: Transaction, child: string) {
  const hold = async (id: string) => {
    const held = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, id))
      .for('key share');
    return held.length > 0;
  };
  const first = await guardiansOf(tx, child);
  for (const id of [child, ...first].toSorted()) {
    if (id === child) await holdAccount(tx, child);
    else await hold(id);
  }
  // Read again now that the child is held: one may have deleted their account, or joined, just before.
  const guardians: string[] = [];
  for (const id of await guardiansOf(tx, child)) {
    if (first.includes(id) || (await hold(id))) guardians.push(id);
  }
  return guardians;
}
