import {
  childConsentHouseholds,
  inHousehold,
  members,
  parentalConsents,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { HouseholdContext } from './context';

/**
 * The sentence someone ticks to consent, exactly as the page shows it, and the language it is in:
 * kept with the consent (ADR-0010 §9). The words are the page's; use cases have none (CODE-26).
 */
export interface ConsentText {
  text: string;
  language: string;
}

/** What a head consenting to a child's use of the service needs (ADR-0010 §9). */
export interface ConsentingContext extends HouseholdContext {
  consentText: ConsentText;
}

/**
 * Keeps that the head acting confirmed their parental responsibility for the child of profile
 * `memberId`, whom they want a profile for, with who did, when and the text they were shown, and
 * makes them the profile's first guardian (ADR-0010 §9 and clarification): it has none yet, as an
 * adult's profile never has (ADR-0029).
 */
export async function keepConsent(tx: Transaction, context: ConsentingContext, memberId: string) {
  const { householdId, consentText } = context;
  // Guardianship and consent are the head's account's, not their membership's (ADR-0010 §9).
  const [head] = await tx
    .select({ accountId: members.accountId })
    .from(members)
    .where(eq(members.id, context.member.id));
  if (!head?.accountId) throw new Error('A head without an account.');
  await tx.insert(profileGuardians).values({ householdId, memberId, accountId: head.accountId });
  await tx.insert(parentalConsents).values({
    householdId,
    memberId,
    givenBy: head.accountId,
    givenAt: new Date(context.clock.now().epochMilliseconds),
    text: consentText.text,
    language: consentText.language,
  });
}

/**
 * Keeps that `account`, who becomes a guardian of managed account `child`, consents too (ADR-0010 §9,
 * clarification): beside the latest consent there is for that account, with the profile it is about,
 * or the name of the one that is gone. Someone needn't be in that household, and never sees it.
 */
export async function keepGuardiansConsent(
  tx: Transaction,
  given: { child: string; account: string; consentText: ConsentText; now: Temporal.Instant },
) {
  const { child, account, consentText, now } = given;
  const found = [];
  for (const id of (await childConsentHouseholds(tx, child)).toSorted()) {
    const [latest] = await inHousehold(tx, id, (own) =>
      own
        .select({
          householdId: parentalConsents.householdId,
          memberId: parentalConsents.memberId,
          childName: parentalConsents.childName,
          childBirthDate: parentalConsents.childBirthDate,
          profileDeletedAt: parentalConsents.profileDeletedAt,
        })
        .from(parentalConsents)
        .where(eq(parentalConsents.childAccountId, child))
        .orderBy(desc(parentalConsents.givenAt), parentalConsents.id)
        .limit(1),
    );
    if (latest) found.push(latest);
  }
  // Rather of a profile that is still there.
  const beside = found.find(({ memberId }) => memberId !== null) ?? found[0];
  if (!beside) throw new Error('A managed account without a consent.');
  await inHousehold(tx, beside.householdId, (own) =>
    own.insert(parentalConsents).values({
      ...{ ...beside, childAccountId: child, givenBy: account },
      ...{ givenAt: new Date(now.epochMilliseconds), ...consentText },
    }),
  );
}

/**
 * Links the consent records of child profile `memberId` to the account `childAccountId` the child gets
 * (ADR-0010 §9, clarification). Not those of an account that was unlinked from the profile, which keeps
 * them (§10). Those of an account that was deleted are the profile's again, so they do go to the new
 * one.
 */
export const linkConsents = (tx: Transaction, memberId: string, childAccountId: string) =>
  tx
    .update(parentalConsents)
    .set({ childAccountId })
    .where(and(eq(parentalConsents.memberId, memberId), isNull(parentalConsents.childAccountId)));

/**
 * Detaches the consent records of child profile `memberId`, or of every profile of household
 * `householdId` if none is given, which are deleted at `now`: they keep the child's name and birth
 * date instead, and their year starts, unless the child still has the account they are for
 * (ADR-0012 §2, §5, clarifications). Its caller does it while the profiles are still whole.
 */
export async function detachConsents(
  tx: Transaction,
  now: Temporal.Instant,
  { householdId, memberId }: { householdId: string; memberId?: string },
) {
  await tx
    .update(parentalConsents)
    .set({
      memberId: null,
      childName: members.name,
      childBirthDate: members.birthDate,
      profileDeletedAt: new Date(now.epochMilliseconds),
    })
    .from(members)
    .where(
      and(
        eq(parentalConsents.householdId, householdId),
        eq(parentalConsents.memberId, members.id),
        memberId === undefined ? undefined : eq(members.id, memberId),
      ),
    );
}

/**
 * Starts the year of the consent records for the child's account `childAccountId`, which is deleted
 * at `now`, where the child's profile is gone already (ADR-0012 §5, clarification). Its caller
 * holds the account, and does it before deleting that, as the records lose it then.
 */
export async function startYearOf(tx: Transaction, now: Temporal.Instant, childAccountId: string) {
  for (const id of (await childConsentHouseholds(tx, childAccountId)).sort()) {
    await inHousehold(tx, id, (own) =>
      own
        .update(parentalConsents)
        .set({ profileDeletedAt: new Date(now.epochMilliseconds) })
        .where(
          and(
            eq(parentalConsents.childAccountId, childAccountId),
            isNotNull(parentalConsents.profileDeletedAt),
          ),
        ),
    );
  }
}
