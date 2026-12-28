import {
  answerGuardians,
  correctAsAgreed,
  correctBirthDate,
  deleteAccount,
  deleteProfile,
  dropRequest,
  membership,
  showsAgain,
  type Flags,
} from '@householdr/application';
import type { GuardianRequestKind, JobQueue, Transaction } from '@householdr/db';
import { holdForDeletion } from './account-deletion';
import { signedInRecently } from './passkeys';
import type { Session, SessionsContext } from './sessions';

// Answering what the guardians of a child decide together (ADR-0029, ADR-0033). It is here for
// deleting the child's account, which takes its sign-in methods and links along.

export type AnswerRequestResult =
  /** It is carried out, as they were the last to agree. */
  | { ok: true; done: GuardianRequestKind }
  /** They agreed, and others still have to; or they didn't, which ended it. */
  | { ok: true; done: 'waiting' | 'refused' }
  /** Whoever asked can't do it themself any more, so it ended. */
  | { ok: false; error: 'lapsed' }
  /** Over already, or not theirs to answer. */
  | { ok: false; error: 'not-found' }
  /** Not while the child is taking the account over, which leaves the request open (ADR-0043 §5). */
  | { ok: false; error: 'taking-over' }
  | { ok: false; error: 'not-recent' };

/** What answering takes, with the flags for what becomes of the tasks of a profile it deletes. */
interface AnsweringContext extends SessionsContext {
  queue: JobQueue;
  flags?: Flags;
}

/**
 * Answers a request for the guardian signed in, and carries it out once every other guardian agreed,
 * as the one who asked would alone: so only while they still could, and all or nothing. The answer is
 * kept first, so should that fail, whoever agreed can agree again.
 */
export async function answerRequest(
  context: AnsweringContext,
  session: Session,
  input: unknown,
): Promise<AnswerRequestResult> {
  const { db, clock } = context;
  const recentSignIn = await signedInRecently(context, session);
  const answer = await answerGuardians(
    { db, clock, account: session.accountId, recentSignIn },
    input,
  );
  if (!answer.ok) return answer;
  if (answer.refused) return { ok: true, done: 'refused' };
  const { id, kind } = answer.request;
  const result = await carryOut(context, answer.request);
  if (result.ok) return { ok: true, done: kind };
  if (result.error === 'guarded') return { ok: true, done: 'waiting' };
  if (result.error === 'taking-over') return { ok: false, error: 'taking-over' };
  // Withdrawn, refused or carried out at that very moment, or it can't be any more.
  return { ok: false, error: (await dropRequest(db, id)) ? 'lapsed' : 'not-found' };
}

type Request = Extract<Awaited<ReturnType<typeof answerGuardians>>, { refused: false }>['request'];

/** Does what `request` asks as the one who asked, if every other guardian agreed by now. */
async function carryOut(
  { db, clock, queue, flags }: AnsweringContext,
  request: Request,
): Promise<{ ok: true } | { ok: false; error: string }> {
  // Whoever asked confirmed it is them when they did, if doing it takes that.
  const asAsked = { db, clock, request: request.id, recentSignIn: true };
  const { childId, householdId, memberId, askedBy, name, birthDate } = request;
  if (childId !== null) {
    const byGuardian = { ...asAsked, guardian: askedBy };
    if (request.kind === 'account.birth-date') {
      return correctBirthDate(byGuardian, { child: childId, birthDate });
    }
    return deleteAccount(
      {
        ...byGuardian,
        queue,
        account: childId,
        holdAccount: (tx: Transaction) =>
          // Whether it still stands is asked as soon as the account is held.
          holdForDeletion(tx, { accountId: childId, stillDue: () => Promise.resolve(true) }),
      },
      // Nobody read a page that says what it does by now, so it does whatever it does.
      { shownAs: 'former member', expected: '', shownAgain: showsAgain },
    );
  }
  const gone = { ok: false, error: 'not-found' } as const;
  if (householdId === null || memberId === null) return gone;
  // What they may do there now, as for anyone who opens the household (ADR-0017 §2).
  const member = await membership({ db, clock }, askedBy, householdId);
  if (!member) return gone;
  const byHead = { ...asAsked, householdId, member };
  return request.kind === 'profile.correct'
    ? correctAsAgreed(byHead, { member: memberId, name, birthDate })
    : deleteProfile({ ...byHead, flags }, { member: memberId });
}
