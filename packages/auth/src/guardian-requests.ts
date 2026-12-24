import {
  answerGuardians,
  correctBirthDate,
  deleteAccount,
  dropRequest,
  showsAgain,
} from '@householdr/application';
import type { Transaction } from '@householdr/db';
import { holdForDeletion } from './account-deletion';
import { signedInRecently } from './passkeys';
import type { Session, SessionsContext } from './sessions';

// Answering what the guardians of a child's managed account decide together (ADR-0033). It is here
// for deleting the account, which takes its sign-in methods and links along.

export type AnswerRequestResult =
  /** It is carried out, as they were the last to agree. */
  | { ok: true; done: 'account.delete' | 'account.birth-date' }
  /** They agreed, and others still have to; or they didn't, which ended it. */
  | { ok: true; done: 'waiting' | 'refused' }
  /** Whoever asked can't do it themself any more, so it ended. */
  | { ok: false; error: 'lapsed' }
  /** Over already, or not theirs to answer. */
  | { ok: false; error: 'not-found' }
  | { ok: false; error: 'not-recent' };

/**
 * Answers a request for the guardian signed in, and carries it out once every other guardian agreed,
 * as the one who asked would alone: so only while they still could, and all or nothing. The answer is
 * kept first, so should that fail, whoever agreed can agree again.
 */
export async function answerRequest(
  context: SessionsContext,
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
  const { id, child, askedBy, kind, birthDate } = answer.request;
  // Every guardian confirmed it is them, whoever asked too, when they did.
  const asAsked = { db, clock, guardian: askedBy, request: id, recentSignIn: true };
  const result =
    kind === 'account.birth-date'
      ? await correctBirthDate(asAsked, { child, birthDate })
      : await deleteAccount(
          {
            ...asAsked,
            account: child,
            holdAccount: (tx: Transaction) =>
              // Whether it still stands is asked as soon as the account is held.
              holdForDeletion(tx, { accountId: child, stillDue: () => Promise.resolve(true) }),
          },
          // Nobody read a page that says what it does by now, so it does whatever it does.
          { shownAs: 'former member', expected: '', shownAgain: showsAgain },
        );
  if (result.ok) return { ok: true, done: kind };
  if (result.error === 'guarded') return { ok: true, done: 'waiting' };
  // Withdrawn, refused or carried out at that very moment, or it can't be any more.
  return { ok: false, error: (await dropRequest(db, id)) ? 'lapsed' : 'not-found' };
}
