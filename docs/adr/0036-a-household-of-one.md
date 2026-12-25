# ADR-0036: A household of one

- **Status:** Draft
- **Date:** 2026-12-25
- **Deciders:** Jens
- **Related:** [ADR-0002](0002-balance-ledger.md) (balances),
  [ADR-0003](0003-burden-estimation.md) (how hard tasks are),
  [ADR-0006](0006-plan-lifecycle-and-completion.md) (draft and publish),
  [ADR-0007](0007-onboarding.md) (setup),
  [ADR-0014](0014-notifications-and-reminders.md) (notifications)

## Context

Someone who lives alone can already use Householdr to keep track of recurring tasks: setup asks for at
least the head ([ADR-0007](0007-onboarding.md) §2). Schedules, "since last done" and reminders all
work for one person. But the app is made for dividing work:

- Balances, shares, points and the reason for each assignment mean nothing with nobody to share with.
- A head reviews and publishes a plan that only they will read.
- **A week alone still counts in the ledger.** A task that isn't done puts the member behind
  ([ADR-0002](0002-balance-ledger.md) §1). When someone moves in later, that debt would give the first
  member more of the work, although nobody ever did it for them.

## Decision

### 1. One rule, no setting

A household with **one current member** is a household of one. Everyone with a profile counts, with or
without an account, children too. A head with a child, or with a partner who hasn't joined yet, isn't
alone.

It is worked out each time and stored nowhere. There is nothing to choose or switch: adding a second
member is enough.

### 2. What isn't shown

In a household of one, the app leaves out what is only about dividing:

- balances, shares, points and the reason for an assignment
- the comparison game, its first round, and the question how hard a task was
- in a task: its baseline and who may or must do it
- on a task in the plan: moving it, swapping it, and who did it
- in setup: step 6, "who does what", which is passed over as step 5 can be

What was set before is kept, but shares and who may or must do a task don't count while there is one
member: every task is theirs, unless they are away.

On the availability page, only the household's time away is offered, as "time away"
([ADR-0005](0005-membership-and-availability.md) §5): nothing is planned, and the clocks of "since
last done" tasks pause.

Texts on the pages that are left don't speak of "everyone in the household" or of sharing fairly. The
page on how the app works stays the same for everyone: whoever starts a household reads it before
anyone could join.

### 3. The plan

Drafts are made and published at the same times as for any household
([ADR-0006](0006-plan-lifecycle-and-completion.md) §2). Only what asks for a review goes:

- Next week's draft is shown as **next week**, without a button to publish it. It can still be changed
  and drafted again.
- *Draft ready for review* ([ADR-0014](0014-notifications-and-reminders.md) §2) isn't sent.
- **Start now** publishes the first plan at once, and no text speaks of checking or publishing.

### 4. The ledger

A plan week whose plan counts on **one member only** is settled with a change of 0 for that member.
Someone who joined after it was drafted isn't counted on ([ADR-0002](0002-balance-ledger.md) §1,
clarification); what they do that week still counts for them.

So weeks alone never put anyone behind or ahead. A balance from when there were others stays as it
was, and counts again when someone joins.

### 5. When someone joins, or the others leave

- With a second member, everything in §2 appears, and the next draft is reviewed and published as
  usual. The first comparison round is offered then.
- When one member is left, it goes again. Balances and history are kept, and are in *Download my data*.
- The household's page keeps its form to add someone. The app doesn't urge anyone to invite others.

## Alternatives considered

- **Leave it as it is.** It works, but most of what a single person sees is not for them, and the debt
  of §4 is unfair to them later.
- **A setting, or a question in setup.** One more choice, which can be wrong as soon as someone moves
  in or out.
- **A separate app or kind of household.** Two products to maintain, and no way to grow from one into
  the other.
- **Publish as soon as the draft is made.** A published plan is frozen, so a change to a task would
  come a week later.
- **Settle weeks alone as usual, and set the balance to zero when someone joins.** That needs a
  correction in the ledger that has to be explained, and loses a balance from before.

## Consequences

- Every page that shows dividing asks one shared question: is this a household of one?
- It amends:
  - [ADR-0001](0001-domain-model-and-weekly-allocation.md) §4 and §7: shares, constraints and reasons
  - [ADR-0002](0002-balance-ledger.md) §1 and §6: what a week alone changes, and who sees balances
  - [ADR-0003](0003-burden-estimation.md): the game, and the question after a task
  - [ADR-0005](0005-membership-and-availability.md) §2: days away
  - [ADR-0006](0006-plan-lifecycle-and-completion.md) §2: the review
  - [ADR-0007](0007-onboarding.md) §2, §3 and §4: setup, starting now, the first round
  - [ADR-0014](0014-notifications-and-reminders.md) §2: the draft notice
- It is built behind a release flag, after the first release.
- No new personal data, and no new kind of household for prices or limits
  ([ADR-0013](0013-monetisation.md)).

## Open questions

- When the others have left, should the last member still see the old balances? Proposed: no, as they
  have no use until someone joins, and the file has them.
