import { randomInt } from 'node:crypto';
import { recoveryCodes, type Database, type JobQueue, type Transaction } from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { queueAccountEmail } from './account-emails';
import { AccountGone, holdAccount } from './holds';
import type { Session } from './sessions';
import { slowHash } from './slow-hash';

/** What codes are made of: capitals and digits, without those that look alike (I, L, O, 0 and 1). */
const codeAlphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A recovery code such as `K3X9-APM7-QRT2-WZ4H`. */
const newCode = () =>
  Array.from({ length: 4 }, () =>
    Array.from({ length: 4 }, () => codeAlphabet.charAt(randomInt(codeAlphabet.length))).join(''),
  ).join('-');

/**
 * A recovery code however it is typed: in lower case, or with spaces or no dashes between its
 * groups (UI-14).
 */
export const recoveryCode = v.pipe(
  v.string(),
  v.maxLength(40),
  v.transform((code) => code.replace(/[\s-]/gu, '').toUpperCase()),
  v.regex(new RegExp(`^[${codeAlphabet}]{16}$`)),
  v.transform((code) => code.replace(/.{4}(?=.)/g, '$&-')),
);

/**
 * What `code` of the account is stored as: its slow hash. The account's random ID is the salt, one
 * for its ten codes, so that checking a code takes one hash.
 */
export const codeHash = (accountId: string, code: string) => slowHash(code, accountId);

/** Ten new codes for the account and what each is stored as, to make before a transaction. */
export async function newRecoveryCodes(accountId: string) {
  const codes = Array.from({ length: 10 }, newCode);
  const rows = await Promise.all(
    codes.map(async (code) => ({ accountId, hash: await codeHash(accountId, code) })),
  );
  return { codes, rows };
}

/** The same, hashed one after another: slower, and on one thread at a time. */
export async function newRecoveryCodesInTurn(accountId: string) {
  const codes = Array.from({ length: 10 }, newCode);
  const rows: { accountId: string; hash: string }[] = [];
  for (const code of codes) rows.push({ accountId, hash: await codeHash(accountId, code) });
  return { codes, rows };
}

/**
 * Gives the account ten new recovery codes in place of any it has, inside `tx`, which holds the
 * account or creates it (ADR-0030 §1). They are returned to be shown once: only hashes are stored.
 */
export async function giveRecoveryCodes(
  tx: Transaction,
  accountId: string,
  made?: Awaited<ReturnType<typeof newRecoveryCodes>>,
): Promise<string[]> {
  const { codes, rows } = made ?? (await newRecoveryCodes(accountId));
  await tx.delete(recoveryCodes).where(eq(recoveryCodes.accountId, accountId));
  await tx.insert(recoveryCodes).values(rows);
  return codes;
}

/**
 * Gives the account its first ten codes, inside `tx`, which holds it: none if it still has any, which
 * stay (ADR-0030 §1, §2).
 */
export async function giveFirstRecoveryCodes(
  tx: Transaction,
  accountId: string,
): Promise<NewCodes> {
  if ((await tx.$count(recoveryCodes, eq(recoveryCodes.accountId, accountId))) > 0) return {};
  return { recoveryCodes: await giveRecoveryCodes(tx, accountId) };
}

/** How many of its recovery codes the session's account hasn't used (ADR-0030 §1). */
export const recoveryCodesLeft = ({ db }: { db: Database }, { accountId }: Session) =>
  db.$count(recoveryCodes, eq(recoveryCodes.accountId, accountId));

/** Ten new codes to show once, if the one just used was the account's last (ADR-0030 §1). */
export interface NewCodes {
  recoveryCodes?: string[];
}

/** How a recovery code is used up. */
export interface UseOptions {
  /** Refuses the last one, where ten new ones can't be shown. */
  keepLast?: boolean;
  /**
   * For the e-mail that new codes replaced the old ones, after the last (ADR-0010 §2, ADR-0014
   * §2); left out where the change the code is for sends it.
   */
  queue?: JobQueue;
}

type UsedRecoveryCode =
  | ({ ok: true } & NewCodes)
  /** Not one of the account's, or used already. */
  | { ok: false; error: 'incorrect' }
  /** The account's last one, where `keepLast`: it stays. */
  | { ok: false; error: 'last-code' };

/**
 * The hash of `code` if it is one of the account's own, unused (ADR-0030 §1), which leaves it so:
 * `useRecoveryCodeOf` uses it up.
 */
export async function unusedRecoveryCode(
  { db }: { db: Database },
  accountId: string,
  code: string,
): Promise<string | null> {
  const hash = await codeHash(accountId, code);
  return (await db.$count(recoveryCodes, itself(accountId, hash))) === 1 ? hash : null;
}

const itself = (accountId: string, hash: string) =>
  and(eq(recoveryCodes.accountId, accountId), eq(recoveryCodes.hash, hash));

/** Uses up the code of `hash` inside `tx`, which holds the account; as `useRecoveryCode`. */
export async function useRecoveryCodeOf(
  tx: Transaction,
  accountId: string,
  hash: string,
  { keepLast = false, queue }: UseOptions = {},
): Promise<UsedRecoveryCode> {
  const code = itself(accountId, hash);
  if ((await tx.$count(recoveryCodes, code)) === 0) return { ok: false, error: 'incorrect' };
  const last = (await tx.$count(recoveryCodes, eq(recoveryCodes.accountId, accountId))) === 1;
  if (last && keepLast) return { ok: false, error: 'last-code' };
  if (last) {
    const codes = await giveRecoveryCodes(tx, accountId);
    if (queue) await queueAccountEmail(tx, queue, accountId, 'recovery-codes-changed');
    return { ok: true, recoveryCodes: codes };
  }
  await tx.delete(recoveryCodes).where(code);
  return { ok: true };
}

/**
 * Uses up one of the account's recovery codes: each works once. The last one makes ten new ones, so
 * nobody runs out (ADR-0030 §1); where those can't be shown, `keepLast` refuses it instead.
 */
export async function useRecoveryCode(
  { db }: { db: Database },
  accountId: string,
  code: string,
  options?: UseOptions,
): Promise<UsedRecoveryCode> {
  const hash = await codeHash(accountId, code);
  try {
    return await db.transaction(async (tx) => {
      // Two uses at once wait for each other, so only one of them is the last.
      await holdAccount(tx, accountId);
      return useRecoveryCodeOf(tx, accountId, hash, options);
    });
  } catch (error) {
    if (error instanceof AccountGone) return { ok: false, error: 'incorrect' };
    throw error;
  }
}
