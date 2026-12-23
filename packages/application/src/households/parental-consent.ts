import { members, parentalConsents, profileGuardians, type Transaction } from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import type { HouseholdContext } from './context';

/** What a head consenting to a child's use of the service needs (ADR-0010 §9). */
export interface ConsentingContext extends HouseholdContext {
  /**
   * The sentence the head ticks to consent, exactly as the page shows it, and the language it is
   * in: kept with the consent (ADR-0010 §9). The words are the page's; use cases have none
   * (CODE-26).
   */
  consentText: { text: string; language: string };
}

/**
 * Keeps that the head acting consents to the use of the service by the child of profile `memberId`,
 * with who gave it, when and the text they were shown, and makes them the profile's first guardian
 * (ADR-0010 §9 and clarification). A profile that has guardians keeps them, and only those: they
 * invite any other (§9).
 */
export async function keepConsent(tx: Transaction, context: ConsentingContext, memberId: string) {
  const { householdId, consentText } = context;
  // Guardianship and consent are the head's account's, not their membership's (ADR-0010 §9).
  const [head] = await tx
    .select({ accountId: members.accountId })
    .from(members)
    .where(eq(members.id, context.member.id));
  if (!head?.accountId) throw new Error('A head without an account.');
  const [guardian] = await tx
    .select({ id: profileGuardians.id })
    .from(profileGuardians)
    .where(eq(profileGuardians.memberId, memberId))
    .limit(1);
  if (!guardian) {
    await tx.insert(profileGuardians).values({ householdId, memberId, accountId: head.accountId });
  }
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
 * Detaches the consent records of child profile `memberId`, or of every profile of household
 * `householdId` if none is given, which are deleted at `now`: they keep the child's name and birth
 * date instead, and their year starts (ADR-0012 §2, §5, clarifications). Its caller does it while the
 * profiles are still whole.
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
