import { households, inHousehold, members, type Database, type Transaction } from '@householdr/db';
import {
  canForAccount,
  countries,
  languages,
  timeZonesOf,
  type Account,
  type Language,
  type SignedIn,
} from '@householdr/domain';
import * as v from 'valibot';
import { defaultFlags } from '../flags/values';
import type { Flags } from '../ports';
import { name } from './name';

/**
 * The languages a household or a new account can have: the app's, or English only while their
 * release flag is off (ADR-0016 §1, §2).
 */
export const offeredLanguages = (flags: Flags = defaultFlags): readonly Language[] =>
  flags.isOn('choose-language') ? languages : ['en'];

/**
 * What the first step of onboarding sends to create a household (ADR-0007 §2, clarifications;
 * CODE-12): its settings, the head's name, and the head's word that they are 18 or older (ADR-0010
 * §1). The time zone is one of the country's.
 */
const entries = {
  name,
  headName: name,
  country: v.picklist(countries),
  timeZone: v.string(),
  // 1 is Monday, 7 is Sunday.
  weekStartDay: v.picklist([1, 2, 3, 4, 5, 6, 7]),
  adult: v.literal(true),
};
export const newHousehold = (flags?: Flags) =>
  v.pipe(
    v.object({ ...entries, language: v.picklist(offeredLanguages(flags)) }),
    v.forward(
      v.check(({ country, timeZone }) => timeZonesOf(country).includes(timeZone)),
      ['timeZone'],
    ),
  );

/** A field of the new household's form. */
export type NewHouseholdField = keyof typeof entries | 'language';

/** The fields of `input` that aren't valid, in the order it sends them (CODE-12). */
export function invalidHouseholdFields(input: unknown, flags?: Flags): NewHouseholdField[] {
  const invalid = (v.safeParse(newHousehold(flags), input).issues ?? []).flatMap(({ path }) => {
    const key = path?.[0]?.key;
    return isNewHouseholdField(key) ? [key] : [];
  });
  return [...new Set(invalid)];
}

/** Whether `key` is one of the new household's fields. */
export const isNewHouseholdField = (key: unknown): key is NewHouseholdField =>
  typeof key === 'string' && (Object.hasOwn(entries, key) || key === 'language');

/** What creating a household needs: the database, or the transaction it joins. */
export interface CreateHouseholdContext {
  db: Database | Transaction;
  /** Who creates it, and their account, as account-level permissions see them. */
  actor: SignedIn;
  account: Account;
  /** Which languages it can have (ADR-0016 §1). */
  flags?: Flags | undefined;
}

type CreateHouseholdResult =
  | { ok: true; householdId: string; memberId: string }
  /** The account can't create one: it hasn't two factors, or it is a child's (ADR-0010 §1, §3). */
  | { ok: false; error: 'not-allowed' }
  /** The fields that aren't valid. */
  | { ok: false; error: 'invalid'; fields: NewHouseholdField[] };

/**
 * Creates a household, with the account creating it as its only head (ADR-0007 §1, §2; ADR-0010
 * §1, §3). Given a transaction, as when the account is created with it, both are created or
 * neither. `householdId` is random, unless who calls it needs to know it again.
 */
export async function createHousehold(
  context: CreateHouseholdContext,
  input: unknown,
  householdId: string = crypto.randomUUID(),
): Promise<CreateHouseholdResult> {
  if (!canForAccount(context.actor, 'household.create', context.account)) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(newHousehold(context.flags), input);
  if (!parsed.success) {
    return { ok: false, error: 'invalid', fields: invalidHouseholdFields(input, context.flags) };
  }
  const {
    name: householdName,
    headName,
    country,
    timeZone,
    language,
    weekStartDay,
  } = parsed.output;
  // The id is chosen before the household is written: row-level security only takes it once the
  // transaction is set to it (CODE-17).
  const memberId = await inHousehold(context.db, householdId, async (tx) => {
    await tx
      .insert(households)
      .values({ id: householdId, name: householdName, country, timeZone, language, weekStartDay });
    const [head] = await tx
      .insert(members)
      .values({
        householdId,
        name: headName,
        role: 'head',
        accountId: context.account.id,
        hadAccount: true,
      })
      .returning({ id: members.id });
    if (!head) throw new Error('No head was written.');
    return head.id;
  });
  return { ok: true, householdId, memberId };
}
