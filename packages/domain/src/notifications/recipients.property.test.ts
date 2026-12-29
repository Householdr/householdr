import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { recipients, type Notifiable, type NotificationEvent } from './recipients';
import { toldInstead } from './reminders';

// Invariants of who hears of what, over generated households and events (TEST-1, ADR-0014 §2).

const member = fc.record({
  id: fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f'),
  role: fc.constantFrom('head', 'adult', 'child'),
  hasAccount: fc.boolean(),
}) satisfies fc.Arbitrary<Notifiable>;
const household = fc.uniqueArray(member, { selector: (m) => m.id, maxLength: 6 });
const id = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f');
const event: fc.Arbitrary<NotificationEvent> = fc.oneof(
  fc.constant({ kind: 'plan.drafted' as const }),
  fc
    .subarray(['a', 'b', 'c', 'd', 'e', 'f'])
    .map((ids) => ({ kind: 'plan.published' as const, assigned: new Set(ids) })),
  fc
    .subarray(['a', 'b', 'c', 'd', 'e', 'f'])
    .map((ids) => ({ kind: 'plan.changed' as const, changed: new Set(ids) })),
  fc.record({
    kind: fc.constant('swap.proposed' as const),
    to: id,
    guardians: fc.subarray(['a', 'b', 'c', 'd', 'e', 'f']).map((ids) => new Set(ids)),
  }),
  fc.record({
    kind: fc.constantFrom(
      'swap.accepted' as const,
      'swap.declined' as const,
      'swap.closed' as const,
    ),
    from: id,
  }),
  fc.constant({ kind: 'membership.ended' as const }),
  fc.constant({ kind: 'completion.waiting' as const }),
  id.map((member) => ({ kind: 'head.named' as const, member })),
  fc
    .subarray(['a', 'b', 'c', 'd', 'e', 'f'])
    .map((ids) => ({ kind: 'guardianship.ended' as const, guardians: new Set(ids) })),
  fc
    .subarray(['a', 'b', 'c', 'd', 'e', 'f'])
    .map((ids) => ({ kind: 'member.came-of-age' as const, guardians: new Set(ids) })),
  id.map((member) => ({ kind: 'head.proposed' as const, member })),
  fc.constant({ kind: 'deletion.started' as const }),
  fc.constant({ kind: 'deletion.restored' as const }),
);
const actor = fc.option(id, { nil: undefined });

describe('recipients invariants (ADR-0014 §2, clarification)', () => {
  it('names only members of the household with an account, each once, never the actor', async () => {
    await fc.assert(
      fc.property(event, household, actor, (e, members, by) => {
        const told = recipients(e, members, by);
        expect(new Set(told).size).toBe(told.length);
        for (const id of told) {
          expect(id).not.toBe(by);
          expect(members.find((m) => m.id === id)?.hasAccount).toBe(true);
        }
      }),
    );
  });

  it('tells of a changed plan only members whose own plan changed (ADR-0006 §5)', async () => {
    await fc.assert(
      fc.property(event, household, actor, (e, members, by) => {
        if (e.kind !== 'plan.changed') return;
        for (const told of recipients(e, members, by)) expect(e.changed.has(told)).toBe(true);
      }),
    );
  });

  it('tells about a swap only the other side of it, or who answers for them (ADR-0006 §5, ADR-0047)', async () => {
    await fc.assert(
      fc.property(event, household, actor, (e, members, by) => {
        const other =
          e.kind === 'swap.proposed'
            ? members.find((m) => m.id === e.to)?.hasAccount === false
              ? toldInstead(members, e.guardians)
              : [e.to]
            : e.kind === 'swap.accepted' || e.kind === 'swap.declined' || e.kind === 'swap.closed'
              ? [e.from]
              : undefined;
        if (other === undefined) return;
        for (const told of recipients(e, members, by)) expect(other).toContain(told);
      }),
    );
  });

  it('tells about a draft only heads, so never someone who can’t see it (ADR-0006 §2)', async () => {
    await fc.assert(
      fc.property(household, actor, (members, by) => {
        for (const id of recipients({ kind: 'plan.drafted' }, members, by)) {
          expect(members.find((m) => m.id === id)?.role).toBe('head');
        }
      }),
    );
  });

  it('tells that a member is no longer in the household every head with an account but the one who removed them, and nobody else (ADR-0018 §8)', async () => {
    await fc.assert(
      fc.property(household, actor, (members, by) => {
        const heads = members
          .filter((m) => m.role === 'head' && m.hasAccount && m.id !== by)
          .map((m) => m.id);
        expect(recipients({ kind: 'membership.ended' }, members, by)).toEqual(heads);
      }),
    );
  });
});
