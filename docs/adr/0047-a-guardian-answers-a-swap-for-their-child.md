# ADR-0047: A guardian answers a swap for their child

- **Status:** Accepted (2026-12-29, Jens)
- **Date:** 2026-12-29
- **Deciders:** Jens
- **Related:** [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3, §9 (guardians),
  [ADR-0017](0017-security-baseline.md) §2 (the permission matrix),
  [ADR-0018](0018-household-safety.md) §5 (the activity log)
- **Supersedes:** in [ADR-0002](0002-balance-ledger.md) §5 (clarification of 2026-10-07) and
  [ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §7, that only a head answers a swap
  offered to a child's profile without an account; in
  [ADR-0014](0014-notifications-and-reminders.md) §2, that *swap proposed to you* goes to members with
  an account only; in [ADR-0018](0018-household-safety.md) §6, that a guardian sees only what their own
  role in the household allows, for such an offer

## Context

A swap can be offered to someone without an account, usually a young child. Nobody was told: the offer
showed only on the plan's page, and only to heads, who answer for a profile without an account. A
reminder of such a member's task already goes to their guardians in the household, or else to the heads.
A parent who isn't a head could not see or answer an offer made to their own child.

## Decision

### 1. A guardian may answer for their own child

**A guardian who is a member of the household may accept or decline a swap offered to their own child
without an account there.** They need two factors, as heads do
([ADR-0010](0010-identity-invitations-and-childrens-accounts.md) §3).

- Heads still can too. The first answer counts, and whoever comes second is told that the swap isn't
  waiting any more.
- They see that offer on the plan's page, for that child only. As for a head, it shows them no balance
  but their own, if they are in the swap themselves.
- The activity log shows it, as when a head answers for someone
  ([ADR-0018](0018-household-safety.md) §5).
- The right ends at once when they stop being the child's guardian, leave the household or are
  suspended, and when the child turns 18 or gets an account.
- They get no other right. Offering the child's tasks and withdrawing an offer stay with heads.

### 2. Whoever can answer is told

*Swap proposed to you*, for someone without an account, goes to that member's **guardians in the
household** who have an account, or, if there are none, to the household's **heads** who do. This is the
rule for reminders ([ADR-0014](0014-notifications-and-reminders.md) §2, clarification of 2026-12-28), with
the same exceptions:

- Whoever made the offer isn't told, and nobody is told in their place.
- A suspended account gets nothing. It still counts, so the heads aren't told in its place.
- A push or an e-mail doesn't go to someone who by then is no longer a guardian of the child or a head.
- A guardian without two factors is told all the same, but as for a head, the plan's page shows them the
  offer only once they have set them up.

It says to whom the swap is offered. The reader's own choices for swaps apply, and it follows what holds
for any offer: once it closes, the notification says that it no longer applies. As several people can be
told, or a head can answer, it says once the offer is accepted or declined **that it has been answered**,
never by whom or what the answer was.

## Alternatives considered

- **Tell only guardians who are heads.** No new right, but a parent who isn't a head would still not
  know what is offered to their child.
- **Tell every guardian and every head.** More messages than needed for one answer.
- **Let guardians do all that heads do for the child.** Nobody asked for it, and heads run the plan.

## Consequences

- The permission matrix has a row of its own for answering a swap, apart from offering and withdrawing.
- With two guardians in the household, both are told and either can answer.
