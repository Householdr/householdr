import { members, parentalConsents, profileGuardians, type Transaction } from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import type { HouseholdContext } from './context';

/** What a head confirming what a child's profile asks needs (ADR-0010 §9, clarification). */
export interface ConsentingContext extends HouseholdContext {
  /**
   * The sentence the head ticks, exactly as the page shows it, and the language it is in: kept
   * with the consent record (ADR-0010 §9). The words are the page's; use cases have none (CODE-26).
   */
  consentText: { text: string; language: string };
}

/**
 * Keeps that the head acting confirmed their parental responsibility for the child of profile
 * `memberId`, whom they want a profile for, with who did, when and the text they were shown, and
 * makes them the profile's first guardian (ADR-0010 §9 and clarifications): it has none yet, as an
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
