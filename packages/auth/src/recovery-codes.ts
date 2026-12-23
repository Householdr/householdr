import { randomInt } from 'node:crypto';
import { recoveryCodes, type Database, type Transaction } from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { AccountGone, holdAccount } from './holds';
import { hashOf } from './links';
import type { Session } from './sessions';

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
 * Gives the account ten new recovery codes in place of any it has, inside `tx`, which holds the
 * account or creates it (ADR-0030 §1). They are returned to be shown once: only hashes are stored.
 */
export async function giveRecoveryCodes(tx: Transaction, accountId: string): Promise<string[]> {
  const codes = Array.from({ length: 10 }, newCode);
  // A fast hash is enough: 79 random bits can't be guessed, unlike a password.
  const rows = codes.map((code) => ({ accountId, hash: hashOf(code) }));
  await tx.delete(recoveryCodes).where(eq(recoveryCodes.accountId, accountId));
  await tx.insert(recoveryCodes).values(rows);
  return codes;
}

/** How many of its recovery codes the session's account hasn't used (ADR-0030 §1). */
export const recoveryCodesLeft = ({ db }: { db: Database }, { accountId }: Session) =>
  db.$count(recoveryCodes, eq(recoveryCodes.accountId, accountId));

/** Ten new codes to show once, if the one just used was the account's last (ADR-0030 §1). */
export interface NewCodes {
  recoveryCodes?: string[];
}

type UsedRecoveryCode =
  | ({ ok: true } & NewCodes)
  /** Not one of the account's, or used already. */
  | { ok: false; error: 'incorrect' }
  /** The account's last one, where `keepLast`: it stays. */
  | { ok: false; error: 'last-code' };

/**
 * Uses up one of the account's recovery codes: each works once. The last one makes ten new ones, so
 * nobody runs out (ADR-0030 §1); where those can't be shown, `keepLast` refuses it instead.
 */
export async function useRecoveryCode(
  { db }: { db: Database | Transaction },
  accountId: string,
  code: string,
  { keepLast = false } = {},
): Promise<UsedRecoveryCode> {
  const its = eq(recoveryCodes.accountId, accountId);
  const itself = and(its, eq(recoveryCodes.hash, hashOf(code)));
  try {
    return await db.transaction(async (tx) => {
      // Two uses at once wait for each other, so only one of them is the last.
      await holdAccount(tx, accountId);
      if ((await tx.$count(recoveryCodes, itself)) === 0) {
        return { ok: false, error: 'incorrect' } as const;
      }
      const last = (await tx.$count(recoveryCodes, its)) === 1;
      if (last && keepLast) return { ok: false, error: 'last-code' } as const;
      if (last) return { ok: true, recoveryCodes: await giveRecoveryCodes(tx, accountId) } as const;
      await tx.delete(recoveryCodes).where(itself);
      return { ok: true } as const;
    });
  } catch (error) {
    if (error instanceof AccountGone) return { ok: false, error: 'incorrect' };
    throw error;
  }
}
