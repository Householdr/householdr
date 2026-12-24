import {
  activityLog,
  households,
  inHousehold,
  members,
  type ActivityAction,
  type Transaction,
} from '@householdr/db';
import { can } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { notifyDeletion } from '../notifications/notify';
import { planningOf } from '../plans/planning';
import { cancelDeletion, closeHousehold, headsOf, isClosed, type TellingContext } from './closing';
import type { HouseholdContext } from './context';
import { isHeadNow } from './head-proposals';
import type { RemovingContext } from './remove-member';

// The household's heads delete it together (ADR-0012 §6, clarifications); the rule is in `closing.ts`.

/**
 * What a head agreeing does now: they start the deletion or confirm it, and whether that closes the
 * household, as nobody else has to agree any more.
 */
const steps = ['start', 'start-closes', 'confirm', 'confirm-closes'] as const;
type Step = (typeof steps)[number];

/** What agreeing would do for head `self`, and which other heads haven't agreed, by name. */
async function stateFor(tx: Transaction, self: string) {
  const heads = await headsOf(tx);
  const others = heads.filter(({ id }) => id !== self);
  const waitsFor = others.filter(({ agreed }) => !agreed).map(({ name }) => name);
  const started = heads.some(({ agreed }) => agreed);
  const step: Step = `${started ? 'confirm' : 'start'}${waitsFor.length === 0 ? '-closes' : ''}`;
  return {
    started,
    agreed: heads.some(({ id, agreed }) => id === self && agreed),
    waitsFor: waitsFor.sort((a, b) => a.localeCompare(b)),
    step,
  };
}

type HouseholdDeletionResult =
  | {
      ok: true;
      household: string;
      /** Whether a head started deleting it. */
      started: boolean;
      /** Whether the head acting agreed. */
      agreed: boolean;
      /** The other heads who haven't agreed, by name. */
      waitsFor: string[];
      /** What agreeing would do, which the page says and sends back. */
      step: Step;
      /** Whether they have to confirm it is them before agreeing (ADR-0010 §6). */
      confirm: boolean;
    }
  /** Only a head with two factors deletes the household (ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' };

/** Where deleting the household stands, for its page (ADR-0012 §6, clarification). */
export async function householdDeletionOf(
  context: RemovingContext,
): Promise<HouseholdDeletionResult> {
  const self = context.member;
  if (!can(self, { action: 'household.delete' })) return { ok: false, error: 'not-allowed' };
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<HouseholdDeletionResult> => {
      if (!(await isHeadNow(tx, self.id))) return { ok: false, error: 'not-allowed' };
      const [household] = await tx.select({ name: households.name }).from(households);
      if (!household) throw new Error('The household of a member is gone.');
      return {
        ok: true,
        household: household.name,
        ...(await stateFor(tx, self.id)),
        confirm: !context.recentSignIn,
      };
    },
  );
}

/** Holds the household, and says whether head `self` may still act in it: it may have closed. */
async function mayAct(tx: Transaction, self: string) {
  await planningOf(tx, { lock: true });
  return !(await isClosed(tx)) && (await isHeadNow(tx, self));
}

/** Logs what a head did about the deletion, which every member sees (ADR-0018 §5). */
const log = (tx: Transaction, context: HouseholdContext, action: ActivityAction) =>
  tx.insert(activityLog).values({
    householdId: context.householdId,
    at: new Date(context.clock.now().epochMilliseconds),
    actorId: context.member.id,
    action,
  });

/** What agreeing sends (CODE-12): what the page said it does. */
const agreeing = v.object({ step: v.picklist(steps) });

type AgreeToDeletionResult =
  /** `closed` once every head agreed. */
  | { ok: true; closed: boolean }
  /** Only a head with two factors deletes the household (ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  /** Their sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  /** Agreeing does something else by now than the page they sent said, so nothing was done. */
  | { ok: false; error: 'changed' }
  /** Not what the page sends. */
  | { ok: false; error: 'invalid' };

/**
 * The head acting agrees to delete the household (ADR-0012 §6, clarification): the first starts it,
 * which tells the other heads (ADR-0014 §2), and the others confirm it. Once every head agreed, the
 * household closes, as it does at once for its only head. It does what the page said, or changes
 * nothing. Agreeing again changes nothing (CODE-19).
 */
export async function agreeToDeletion(
  context: RemovingContext & TellingContext,
  input: unknown,
): Promise<AgreeToDeletionResult> {
  const self = context.member;
  if (!can(self, { action: 'household.delete' })) return { ok: false, error: 'not-allowed' };
  const parsed = v.safeParse(agreeing, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<AgreeToDeletionResult> => {
      if (!(await mayAct(tx, self.id))) return { ok: false, error: 'not-allowed' };
      const { step, agreed, started } = await stateFor(tx, self.id);
      if (agreed) return { ok: true, closed: false };
      if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
      if (step !== parsed.output.step) return { ok: false, error: 'changed' };
      await tx.update(members).set({ agreedToDelete: true }).where(eq(members.id, self.id));
      await log(tx, context, started ? 'deletion.confirmed' : 'deletion.started');
      const at = context.clock.now();
      const closed = step === 'start-closes' || step === 'confirm-closes';
      if (closed) await closeHousehold(tx, at, { queue: context.queue, by: self.id });
      else if (!started) {
        await notifyDeletion(tx, 'deletion.started', {
          householdId: context.householdId,
          at,
          actor: self.id,
        });
      }
      return { ok: true, closed };
    },
  );
}

/**
 * A head cancels the household's deletion, whoever started it (ADR-0012 §6, clarification), as long as
 * the household hasn't closed. It destroys nothing, so it needs no recent sign-in. With none to
 * cancel, it changes nothing (CODE-19).
 */
export async function cancelHouseholdDeletion(
  context: HouseholdContext,
): Promise<{ ok: true } | { ok: false; error: 'not-allowed' }> {
  const self = context.member;
  if (!can(self, { action: 'household.delete' })) return { ok: false, error: 'not-allowed' };
  return inHousehold(context.db, context.householdId, async (tx) => {
    if (!(await mayAct(tx, self.id))) return { ok: false, error: 'not-allowed' } as const;
    if (await cancelDeletion(tx)) await log(tx, context, 'deletion.cancelled');
    return { ok: true } as const;
  });
}
