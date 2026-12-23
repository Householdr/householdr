import {
  atVersion,
  households,
  inHousehold,
  invitations,
  members,
  nextVersion,
  type Transaction,
} from '@householdr/db';
import { can, householdDate, isAdultOn, type Member, type Role } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { planningOf } from '../plans/planning';
import { basisOf, seen, shareColumns, type ShareRow } from '../shares/member-share';
import { keepDefaultShare } from '../shares/share-changes';
import { changeLog } from './change-log';
import type { HouseholdContext } from './context';
import { isCurrentMember } from './former-members';
import { name } from './name';
import { keepConsent, type ConsentingContext } from './parental-consent';
import { childBirthDate, problemsOf, type ProfileProblem } from './profile-fields';

/** A profile as whoever may correct it sees it (ADR-0012 §6). */
interface ProfileDetails {
  name: string;
  role: Role;
  /** A child's, as `YYYY-MM-DD`, for the heads who keep it; null for anyone else. */
  birthDate: string | null;
  /** What a correction is made from (ADR-0019 §5). */
  version: number;
}

/** What the member acting may correct of a profile (ADR-0012 §6). */
interface Correctable {
  /** Their own name, or a head the name of a profile without an account. */
  name: boolean;
  /**
   * A head the role and birth date of a profile without an account. A child's with an account wait
   * for managed accounts: its birth date is its guardians' (§6, clarification), which a head
   * changing the role would erase.
   */
  details: boolean;
}

function correctable(actor: Member, row: ShareRow): Correctable {
  const member = seen(row);
  return {
    name: can(actor, { action: 'profile.name', member }),
    details: !member.hasAccount && can(actor, { action: 'profile.details', member }),
  };
}

const detailsOf = (row: ShareRow, may: Correctable): ProfileDetails => ({
  name: row.name,
  role: row.role,
  birthDate: may.details ? row.birthDate : null,
  version: row.version,
});

const memberId = v.pipe(v.string(), v.uuid());

/** Member `id` of the household now, locked until the transaction ends. */
export async function lockedProfile(tx: Transaction, id: string): Promise<ShareRow | undefined> {
  const [row] = await tx
    .select(shareColumns)
    .from(members)
    .where(and(eq(members.id, id), isCurrentMember))
    .for('update');
  return row;
}

type ProfileToCorrectResult =
  | {
      ok: true;
      household: string;
      profile: ProfileDetails;
      /** Whether they may correct its role and birth date too, not only its name. */
      details: boolean;
      /** Whether it is the profile of the member acting. */
      own: boolean;
      /** Whether they may delete it: a head, one without an account (ADR-0012 §6). */
      deletable: boolean;
    }
  /** No such member in the household now. */
  | { ok: false; error: 'not-found' }
  /** Nothing of it is theirs to correct (ADR-0012 §6). */
  | { ok: false; error: 'not-allowed' };

/** A profile as it stands, for whoever may correct something of it (ADR-0012 §6). */
export async function profileToCorrect(
  context: HouseholdContext,
  input: { member: unknown },
): Promise<ProfileToCorrectResult> {
  const id = input.member;
  if (!v.is(memberId, id)) return { ok: false, error: 'not-found' };
  return inHousehold(context.db, context.householdId, async (tx) => {
    const row = await lockedProfile(tx, id);
    if (!row) return { ok: false as const, error: 'not-found' as const };
    const may = correctable(context.member, row);
    if (!may.name) return { ok: false as const, error: 'not-allowed' as const };
    const [household] = await tx.select({ name: households.name }).from(households);
    if (!household) throw new Error('The household of a member is gone.');
    return {
      ok: true as const,
      household: household.name,
      profile: detailsOf(row, may),
      details: may.details,
      own: row.id === context.member.id,
      deletable: can(context.member, { action: 'profile.delete', member: seen(row) }),
    };
  });
}

/** What correcting a profile sends, before it is checked. */
interface ProfileCorrection {
  member: unknown;
  name: unknown;
  role: unknown;
  birthDate: unknown;
  consent: unknown;
  version: unknown;
}

/** Why a correction isn't accepted, in the form's order (CODE-12). */
const problemOrder = ['name', 'role', 'underAge', 'birthDate', 'adult', 'consent'] as const;

/** Whether `row` is a child who, by the birth date kept for them, is under 18 on `today`. */
const isUnderAge = (row: ShareRow, today: Temporal.PlainDate) =>
  row.role === 'child' &&
  row.birthDate !== null &&
  !isAdultOn(Temporal.PlainDate.from(row.birthDate), today);

/**
 * What a correction of `row` may send, on the household's date `today` (CODE-12). A child needs a
 * birth date, and one whose birth date says they are under 18 can't be made an adult (ADR-0012 §6,
 * clarification). Making an adult's profile a child's needs the consent that adding a child does, which
 * is never assumed (ADR-0010 §9, PRIN-14).
 */
const correction = (row: ShareRow, may: Correctable, child: boolean, today: Temporal.PlainDate) =>
  v.object({
    name,
    role: v.pipe(
      v.picklist(may.details ? (['adult', 'child'] as const) : [row.role]),
      // The message tells this problem apart from the others.
      v.check((role) => role === 'child' || !isUnderAge(row, today), 'underAge'),
    ),
    birthDate: child && may.details ? childBirthDate(today) : v.unknown(),
    consent: child && row.role !== 'child' ? v.literal(true) : v.unknown(),
  });

const loadedVersion = v.pipe(v.number(), v.integer(), v.minValue(1));

type CorrectProfileResult =
  | { ok: true }
  | { ok: false; error: 'not-found' }
  /** Nothing of it is theirs to correct (ADR-0012 §6). */
  | { ok: false; error: 'not-allowed' }
  | { ok: false; error: 'invalid'; problems: ProfileProblem[] }
  /** Someone changed the member since the form was loaded, so nothing was saved (ADR-0019 §5). */
  | { ok: false; error: 'conflict'; current: ProfileDetails };

/**
 * Corrects a profile from the version its form was loaded with (ADR-0012 §6, ADR-0019 §5): a member
 * their own name in the household, or a head the name, role and birth date of a profile without an
 * account. What isn't theirs to correct stays as it is, whatever is sent. The version comes first:
 * what is sent is only checked against the profile it was made from.
 *
 * A child is made an adult only once the birth date kept for them, not one sent along, says 18 or
 * older (§6, clarification). An adult has no birth date (§2). A profile made a child's needs one, with the head's consent as
 * when adding a child (ADR-0010 §9), and its invitation link goes, which only adults have (§5). One
 * made an adult's keeps its guardians and consent records: no guardian is removed by another
 * (ADR-0018 §6), and the records are proof kept as long as the profile (ADR-0012 §5). The default
 * share the role and age give changes from the next unpublished plan (ADR-0001 §4).
 *
 * Once the household has started, a head's correction is in the activity log, without what it
 * changed (ADR-0018 §5); before, the start entry lists whose profile was corrected (§5,
 * clarification). A member's own isn't in either: it affects nobody else.
 */
export async function correctProfile(
  context: ConsentingContext,
  input: ProfileCorrection,
): Promise<CorrectProfileResult> {
  const id = input.member;
  if (!v.is(memberId, id)) return { ok: false, error: 'not-found' };
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<CorrectProfileResult> => {
    // Before the member's row, the order Start locks them in.
    const log = await changeLog(tx, context);
    const row = await lockedProfile(tx, id);
    if (!row) return { ok: false, error: 'not-found' };
    const may = correctable(context.member, row);
    if (!may.name) return { ok: false, error: 'not-allowed' };
    const version = v.safeParse(loadedVersion, input.version);
    if (!version.success) return { ok: false, error: 'invalid', problems: [] };
    if (row.version !== version.output) {
      return { ok: false, error: 'conflict', current: detailsOf(row, may) };
    }

    const planning = await planningOf(tx);
    const now = context.clock.now();
    const sent = {
      ...input,
      role: may.details ? input.role : row.role,
    };
    const child = sent.role === 'child';
    const today = householdDate(now, planning.calendar.timeZone);
    const parsed = v.safeParse(correction(row, may, child, today), sent);
    if (!parsed.success) {
      return { ok: false, error: 'invalid', problems: problemsOf(parsed.issues, problemOrder) };
    }
    const { name, role } = parsed.output;
    const born = parsed.output.birthDate;
    const birthDate = !child
      ? null
      : born instanceof Temporal.PlainDate
        ? born.toString()
        : row.birthDate;
    const forAnother = id !== context.member.id;
    const newBasis = role !== row.role || birthDate !== row.birthDate;
    if (name === row.name && !newBasis) return { ok: true };

    if (newBasis) {
      await keepDefaultShare(tx, planning, now, {
        householdId,
        memberId: id,
        basis: basisOf(row),
        set: row.sharePercent,
      });
    }
    await tx
      .update(members)
      .set({
        name,
        role,
        birthDate,
        version: nextVersion(members),
        // Listed in the start entry, as nothing is logged yet.
        ...(forAnother && !planning.firstWeek && { correctedBeforeStart: true }),
      })
      .where(atVersion(members, id, row.version));
    if (child && row.role !== 'child') {
      await keepConsent(tx, context, id);
      await tx.delete(invitations).where(eq(invitations.memberId, id));
    }
    if (forAnother) await log('profile.corrected', id);
    return { ok: true };
  });
}
